import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import * as all from '@civkit/fs';
import { FancyFile } from '@civkit/fs/fancy-file';
import { AbstractTempFileManger } from '@civkit/fs/temp';
import { AbstractStorageManager } from '@civkit/fs/file-storage';
import { mimeOf, parseContentType } from '@civkit/fs/mime';

describe('@civkit/fs entry point', () => {
    it('re-exports every module', () => {
        assert.equal(all.FancyFile, FancyFile);
        assert.equal(all.AbstractTempFileManger, AbstractTempFileManger);
        assert.equal(all.AbstractStorageManager, AbstractStorageManager);
        assert.equal(all.mimeOf, mimeOf);
        assert.equal(all.parseContentType, parseContentType);
    });
});
