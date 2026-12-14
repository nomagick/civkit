import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import lodash from 'lodash';
import _, { get, omit } from '@civkit/core/lodash';
import { _ as rootLodash } from '@civkit/core';

describe('@civkit/core/lodash', () => {
    it('is the very same lodash instance, default and named', () => {
        assert.equal(_, lodash);
        assert.equal(get, lodash.get);
        assert.equal(rootLodash, lodash);
        assert.deepEqual(omit({ a: 1, b: 2 }, 'b'), { a: 1 });
    });
});
