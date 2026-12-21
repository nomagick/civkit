#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { VscodeSetup } from './vscode-setup.ts';

const USAGE = `Usage: civ-fe-vscode <command> [options]

Commands:
  install             Install the Civ-FE Templates extension: highlights html\`\` (HTML),
                      xhtml\`\` and svg\`\` (XML), css\`\` (CSS) and the JavaScript in {{ }} and
                      template attributes; highlights .ets as TypeScript, opens .tpl as HTML, and
                      has the TypeScript 7 extension serve .ets, .html and .tpl files.
                        --code <cli>       VS Code's command line (default: code)
                        --extensions-dir <dir>  passed on to it
  vsix [file]         Write the extension as a VSIX (default: ./civkit.civ-fe-templates.vsix),
                      to install by hand: Extensions view > ... > Install from VSIX.
  settings [dir]      Associate .tpl with HTML in <dir>/.vscode/settings.json (default dir: .),
                      and remove an association of .ets with typescript, which breaks editing.`;

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        code: { type: 'string', default: 'code' },
        'extensions-dir': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
    },
});

const setup = new VscodeSetup();
const [command, target] = positionals;

switch (values.help ? 'help' : command) {
    case 'install': {
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-vscode-'));
        try {
            const extraArgs = values['extensions-dir'] ? ['--extensions-dir', values['extensions-dir']] : [];
            const result = setup.install({ code: values.code, extraArgs, workDir });
            process.stdout.write(result.output);
            if (result.status !== 0) {
                process.stderr.write(`\nInstalling failed. Write the VSIX with \`civ-fe-vscode vsix\` and install it from the Extensions view instead.\n`);
                process.exitCode = 1;
            } else {
                console.log('Reload VS Code windows to apply it.');
            }
        } finally {
            fs.rmSync(workDir, { recursive: true, force: true });
        }
        break;
    }
    case 'vsix': {
        console.log(setup.writeVsix(target ?? `${setup.extensionId}.vsix`));
        break;
    }
    case 'settings': {
        const result = setup.writeWorkspaceSettings(target ?? '.');
        if (result.written) {
            console.log(`Updated ${result.file}`);
        } else {
            process.stderr.write(`${result.file} has comments, which rewriting would drop. Add this to it, and remove any "*.ets": "typescript" association:\n${result.snippet}\n`);
            process.exitCode = 1;
        }
        break;
    }
    case 'help': {
        console.log(USAGE);
        break;
    }
    default: {
        process.stderr.write(`${USAGE}\n`);
        process.exitCode = 1;
    }
}
