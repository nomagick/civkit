'use strict';

/** The TypeScript 7 extension, whose language server runs content mappers. */
const TYPESCRIPT_EXTENSION_ID = 'TypeScriptTeam.native-preview';
const CONTRIBUTOR_ID = 'civkit.civ-fe-templates';
/** The extensions @civkit/fe-tsmapper maps (its package.json `typescript.contentMapper.extensions`). */
const MAPPED_EXTENSIONS = ['.ets', '.html', '.tpl'];

/**
 * Registers the mapped extensions with the TypeScript 7 extension. It then reports documents
 * with these extensions to its language server when they open, so the server loads their project
 * and serves them (hover, errors, ...) even when no TypeScript file of the project is open. The
 * documents are synced by extension, which is why `.ets` is not a `typescript` document: as one,
 * it would be synced twice.
 */
async function activate(context, vscode = require('vscode')) {
    const typescript = vscode.extensions.getExtension(TYPESCRIPT_EXTENSION_ID);
    if (!typescript) {
        return;
    }
    const api = await typescript.activate();
    if (typeof api?.registerContentMappers !== 'function') {
        return;
    }
    context.subscriptions.push(api.registerContentMappers(CONTRIBUTOR_ID, [{ extensions: MAPPED_EXTENSIONS }]));
}

function deactivate() { }

module.exports = { activate, deactivate, TYPESCRIPT_EXTENSION_ID, CONTRIBUTOR_ID, MAPPED_EXTENSIONS };
