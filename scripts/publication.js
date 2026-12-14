#!/usr/bin/env node
// Release helpers for the packages/ workspace (the @civkit/* packages).
//
//   node scripts/publication.js check                 verify manifests against the built code (run after `npm run build`)
//   node scripts/publication.js version               copy the root version into every package, siblings as ^<major>
//   node scripts/publication.js audit [--audit-level low] [--ack-audit @civkit/a,@civkit/b]
//                                                     npm audit each package in its own dir under build/audit/<pkg>/
//   node scripts/publication.js publish [--tag beta] [--dry-run] [--audit-level low] [--ack-audit ...]
//                                                     check + audit everything first, then publish in dependency order
//
// --ack-audit accepts the audit failures of the named packages (still reported, no longer blocking).
// --dry-run never stops at the audit, so every tarball is listed; it exits non-zero on unacknowledged failures.
//
// Lockstep versioning: every package carries the root package.json version, and depends on its
// siblings as peers on the same major (^1.0.0 allows any 1.x), so a project ends up with one copy
// of each package and a release of one package doesn't force the others to republish.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const AUDIT_DIR = path.join(ROOT, 'build', 'audit');
const SCOPE = '@civkit/';
// @civkit/core may only depend on these; anything else belongs in another package.
// @types/lodash ships with core because @civkit/core/lodash re-exports lodash's types.
const CORE_DEPENDENCIES = ['lodash', '@types/lodash', 'reflect-metadata', 'tslib'];
const CORE_PEERS = ['tsyringe'];
const BUILTINS = new Set(builtinModules);
// Loaded only where present (original-fs exists inside Electron); never a dependency.
const IGNORED = new Set(['original-fs']);

function fail(msg) {
    console.error(`publication: ${msg}`);
    process.exit(1);
}

function readJson(p) {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(p, obj) {
    fs.writeFileSync(p, JSON.stringify(obj, null, 4) + '\n');
}

const rootPkg = readJson(path.join(ROOT, 'package.json'));

/** Range siblings use for each other: the current major, any minor and patch. */
function siblingRange() {
    const m = /^(\d+)\.\d+\.\d+/.exec(rootPkg.version);
    if (!m) {
        fail(`root version "${rootPkg.version}" is not semver`);
    }
    return `^${m[1]}.0.0`;
}

/** Workspace dirs; supports plain paths and trailing `dir/*` globs. */
function workspaceDirs() {
    return rootPkg.workspaces.flatMap((ws) => {
        if (!ws.endsWith('/*')) {
            return [path.join(ROOT, ws)];
        }
        const parent = path.join(ROOT, ws.slice(0, -2));
        return fs.readdirSync(parent, { withFileTypes: true })
            .filter((x) => x.isDirectory() && fs.existsSync(path.join(parent, x.name, 'package.json')))
            .map((x) => path.join(parent, x.name));
    });
}

/** name -> { dir, manifest } for every workspace package. */
function loadPackages() {
    const pkgs = new Map();
    for (const dir of workspaceDirs()) {
        const manifest = readJson(path.join(dir, 'package.json'));
        pkgs.set(manifest.name, { dir, manifest });
    }
    return pkgs;
}

function isSibling(name) {
    return name.startsWith(SCOPE);
}

function siblingsOf(manifest) {
    return Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).filter(isSibling);
}

function publishOrder(pkgs) {
    const order = [];
    const state = new Map();
    const visit = (name, trail) => {
        if (state.get(name) === 'done') {
            return;
        }
        if (state.get(name) === 'active') {
            fail(`dependency cycle: ${[...trail, name].join(' -> ')}`);
        }
        if (!pkgs.has(name)) {
            fail(`${trail[trail.length - 1]} depends on ${name}, which is not a workspace package`);
        }
        state.set(name, 'active');
        for (const dep of siblingsOf(pkgs.get(name).manifest)) {
            visit(dep, [...trail, name]);
        }
        state.set(name, 'done');
        order.push(name);
    };
    for (const name of pkgs.keys()) {
        visit(name, []);
    }
    return order;
}

function optionValue(args, flag) {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
}

// ---------------------------------------------------------------- check

const SPECIFIER_RX = /(\brequire\s*\(\s*|\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)(["'])([^"'\n]+)\2/g;

function bareName(spec) {
    if (spec.startsWith('.') || spec.startsWith('node:')) {
        return null;
    }
    const parts = spec.split('/');
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    return BUILTINS.has(name) ? null : name;
}

function walk(dir, acc = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            walk(p, acc);
        } else if (/\.(js|d\.ts)$/.test(ent.name)) {
            acc.push(p);
        }
    }
    return acc;
}

/** Packages the built output of one package imports (.js and .d.ts: types count for consumers). */
function usedImports(dir) {
    const out = path.join(dir, 'build');
    if (!fs.existsSync(out)) {
        fail(`${path.relative(ROOT, out)} not found, run "npm run build" first`);
    }
    const used = new Set();
    for (const file of walk(out)) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(SPECIFIER_RX)) {
            const name = bareName(m[3]);
            if (name && !IGNORED.has(name)) {
                used.add(name);
            }
        }
    }
    return used;
}

function check() {
    const pkgs = loadPackages();
    const problems = [];
    for (const [name, { dir, manifest }] of pkgs) {
        if (manifest.publishConfig?.access !== 'public') {
            problems.push(`${name}: publishConfig.access must be "public" (scoped packages default to restricted)`);
        }
        if (manifest.version !== rootPkg.version) {
            problems.push(`${name}: version ${manifest.version}, root is ${rootPkg.version} (run "version")`);
        }
        const declared = { ...manifest.dependencies, ...manifest.peerDependencies };
        for (const sib of siblingsOf(manifest)) {
            if (declared[sib] !== siblingRange()) {
                problems.push(`${name}: ${sib} must be "${siblingRange()}", found "${declared[sib]}" (run "version")`);
            }
            if (!manifest.peerDependencies?.[sib]) {
                problems.push(`${name}: ${sib} belongs in peerDependencies, so a project gets a single copy`);
            }
        }
        const used = usedImports(dir);
        used.delete(name);
        for (const dep of used) {
            if (!(dep in declared)) {
                problems.push(`${name}: imports "${dep}" but does not declare it`);
            }
        }
        for (const dep of Object.keys(declared)) {
            // @types/x counts as used when x is imported (@types/a__b is for @a/b).
            const typed = dep.startsWith('@types/') ? dep.slice(7).replace(/^(.+?)__/, '@$1/') : dep;
            if (!used.has(typed)) {
                problems.push(`${name}: declares "${dep}" but never imports it`);
            }
        }
        if (name === `${SCOPE}core`) {
            for (const dep of Object.keys(manifest.dependencies || {})) {
                if (!CORE_DEPENDENCIES.includes(dep)) {
                    problems.push(`${name}: "${dep}" is not allowed in core (only ${CORE_DEPENDENCIES.join(', ')}); move the module to another package`);
                }
            }
            for (const dep of Object.keys(manifest.peerDependencies || {})) {
                if (!CORE_PEERS.includes(dep)) {
                    problems.push(`${name}: peer "${dep}" is not allowed in core (only ${CORE_PEERS.join(', ')})`);
                }
            }
        }
    }
    publishOrder(pkgs);
    if (problems.length) {
        fail(`\n  ${problems.join('\n  ')}`);
    }
    console.log(`check passed for ${pkgs.size} packages`);
}

// ---------------------------------------------------------------- version

function version() {
    const pkgs = loadPackages();
    for (const [name, { dir, manifest }] of pkgs) {
        manifest.version = rootPkg.version;
        for (const sec of ['dependencies', 'peerDependencies']) {
            for (const dep of Object.keys(manifest[sec] || {})) {
                if (isSibling(dep)) {
                    manifest[sec][dep] = siblingRange();
                }
            }
        }
        writeJson(path.join(dir, 'package.json'), manifest);
        console.log(`${name}@${rootPkg.version}`);
    }
}

// ---------------------------------------------------------------- audit / publish

/**
 * Audit every package in its own directory under build/audit/<pkg>/: a private manifest with just
 * that package's external dependencies and peers (what a consumer installs with it), a freshly
 * resolved lockfile, then `npm audit`. Siblings are left out; each is audited in its own directory.
 */
function audit(args) {
    const level = optionValue(args, '--audit-level') || 'low';
    const pkgs = loadPackages();
    const acked = new Set((optionValue(args, '--ack-audit') || '').split(',').map((x) => x.trim()).filter(Boolean));
    for (const name of acked) {
        if (!pkgs.has(name)) {
            fail(`--ack-audit names ${name}, which is not a workspace package`);
        }
    }
    const failed = [];
    for (const name of publishOrder(pkgs)) {
        const { manifest } = pkgs.get(name);
        const external = Object.fromEntries(
            Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies }).filter(([dep]) => !isSibling(dep))
        );
        const short = name.replace(SCOPE, '');
        const dir = path.join(AUDIT_DIR, short);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        writeJson(path.join(dir, 'package.json'), { name: `${short}-audit`, private: true, dependencies: external });

        console.log(`\n==> audit ${name} (${Object.keys(external).length} external, level ${level})`);
        if (!Object.keys(external).length) {
            console.log('no external dependencies');
            continue;
        }
        execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--no-workspaces'], {
            cwd: dir, stdio: 'inherit',
        });
        try {
            execFileSync('npm', ['audit', `--audit-level=${level}`, '--no-workspaces'], { cwd: dir, stdio: 'inherit' });
        } catch {
            failed.push(name);
        }
    }
    const accepted = failed.filter((name) => acked.has(name));
    const blocking = failed.filter((name) => !acked.has(name));
    if (accepted.length) {
        console.error(`publication: audit failures acknowledged for: ${accepted.join(', ')}`);
    }
    const unneeded = [...acked].filter((name) => !failed.includes(name));
    if (unneeded.length) {
        console.error(`publication: --ack-audit not needed for (audit passed): ${unneeded.join(', ')}`);
    }
    if (blocking.length) {
        const msg = `npm audit failed (level ${level}) for: ${blocking.join(', ')} (acknowledge with --ack-audit)`;
        if (args.includes('--dry-run')) {
            // A rehearsal reports the failure and carries on, so every tarball still gets listed.
            console.error(`publication: ${msg}`);

            return blocking;
        }
        fail(msg);
    }
    console.log(accepted.length ? '\naudit passed, with acknowledged failures' : '\naudit passed for every package');

    return [];
}

function publish(args) {
    // Check and audit everything first, so nothing goes out half released.
    check();
    const auditFailures = audit(args);
    const tag = optionValue(args, '--tag') || 'latest';
    const extra = args.includes('--dry-run') ? ['--dry-run'] : [];
    const pkgs = loadPackages();
    for (const name of publishOrder(pkgs)) {
        const { dir } = pkgs.get(name);
        fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(dir, 'LICENSE'));
        console.log(`\n==> publish ${name}`);
        execFileSync('npm', ['publish', '--access', 'public', '--tag', tag, ...extra], { cwd: dir, stdio: 'inherit' });
    }
    if (auditFailures.length) {
        fail(`dry run done, but a real publish would stop: npm audit failed for ${auditFailures.join(', ')}`);
    }
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
    case 'check':
        check();
        break;
    case 'version':
        version();
        break;
    case 'audit':
        audit(rest);
        break;
    case 'publish':
        publish(rest);
        break;
    default:
        fail('usage: publication.js check | version | audit [--audit-level <level>] | ' +
            'publish [--tag <tag>] [--dry-run] [--audit-level <level>] [--ack-audit <names>]');
}
