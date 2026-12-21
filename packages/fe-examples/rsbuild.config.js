import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@rsbuild/core';
import { pluginCivTsc } from '@civkit/fe-rsbuild';

// tsc compiles basics/ (.ts and .ets) into build/basics/ (see basics/tsconfig.json), through
// pluginCivTsc; Rsbuild bundles that JavaScript together with each page's index.html.
// One page per directory under basics/, plus the index page.
const PAGES_DIR = 'basics';
const COMPILED_DIR = 'build/basics';

const pages = fs.readdirSync(PAGES_DIR, { withFileTypes: true })
    .filter((x) => x.isDirectory() && fs.existsSync(path.join(PAGES_DIR, x.name, 'index.html')))
    .map((x) => x.name);

const entry = { index: `./${COMPILED_DIR}/main.js` };
for (const page of pages) {
    entry[page] = `./${COMPILED_DIR}/${page}/main.js`;
}

export default defineConfig({
    source: { entry },
    html: {
        template: ({ entryName }) => entryName === 'index' ?
            `./${PAGES_DIR}/index.html` :
            `./${PAGES_DIR}/${entryName}/index.html`,
    },
    output: { distPath: { root: 'dist' } },
    server: { port: 3006 },
    // The monorepo's `typescript` is 6.x; .ets files need 7.1 or later.
    plugins: [pluginCivTsc({ project: `${PAGES_DIR}/tsconfig.json`, typescript: 'typescript-7' })],
});
