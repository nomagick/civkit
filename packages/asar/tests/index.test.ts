import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import * as all from '@civkit/asar';
import { AsarArchive, SynchronousAsarArchive } from '@civkit/asar/archive';
import { AsarArchiveWriter } from '@civkit/asar/writer';

describe('@civkit/asar entry point', () => {
    it('re-exports every module', () => {
        assert.equal(all.AsarArchive, AsarArchive);
        assert.equal(all.SynchronousAsarArchive, SynchronousAsarArchive);
        assert.equal(all.AsarArchiveWriter, AsarArchiveWriter);
    });

    it('AsarArchiveWriter is an AsarArchive', () => {
        assert.ok(AsarArchiveWriter.prototype instanceof AsarArchive);
    });
});
