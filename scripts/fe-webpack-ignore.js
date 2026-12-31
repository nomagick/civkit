// civ-router imports routes given by URL with a native import(). tsc wraps the specifier in
// __rewriteRelativeImportExtension() and strips comments, so the bundler hint can only be added
// to the emitted file: without it every Rspack/webpack consumer gets a dynamic-import warning.
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '../packages/fe/build/civ-router.js');
const anchor = 'import(__rewriteRelativeImportExtension(';
const patched = 'import(/* webpackIgnore: true */ __rewriteRelativeImportExtension(';

const source = readFileSync(file, 'utf8');

if (!source.includes(patched)) {
    const at = source.indexOf(anchor);
    if (at === -1 || source.indexOf(anchor, at + 1) !== -1) {
        throw new Error(`Expected exactly one "${anchor}" in ${file}`);
    }
    writeFileSync(file, source.slice(0, at) + patched + source.slice(at + anchor.length));
}
