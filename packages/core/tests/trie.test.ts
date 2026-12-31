import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TrieNode } from '@civkit/core/trie';

function buildSample() {
    const root = new TrieNode<string, string>('', 'root');
    root.insert('a', 'b', 'c');
    root.insert('a', 'd');
    root.insert('e');

    return root;
}

describe('TrieNode', () => {
    it('stores key and payload; a fresh node is a parentless leaf', () => {
        const n = new TrieNode('k', { v: 1 });
        assert.equal(n.key, 'k');
        assert.deepEqual(n.payload, { v: 1 });
        assert.equal(n.parent, null);
        assert.equal(n.isLeaf, true);
        assert.deepEqual(n.fullPath, ['k']);
    });

    it('insert() creates the chain, links parents and returns the deepest node', () => {
        const root = new TrieNode<string>('');
        const leaf = root.insert('a', 'b', 'c');
        assert.equal(leaf.key, 'c');
        assert.equal(leaf.payload, undefined);
        assert.deepEqual(leaf.fullPath, ['', 'a', 'b', 'c']);
        assert.equal(leaf.parent!.parent!.parent, root);
        assert.equal(root.isLeaf, false);
        assert.equal(leaf.isLeaf, true);
    });

    it('insert() reuses existing nodes instead of replacing them', () => {
        const root = new TrieNode<string, number>('');
        const ab = root.insert('a', 'b');
        ab.payload = 42;
        const abc = root.insert('a', 'b', 'c');
        assert.equal(abc.parent, ab);
        assert.equal(root.insert('a', 'b'), ab);
        assert.equal(ab.payload, 42);
        assert.equal(root.children?.size, 1);
    });

    it('insert() with no series returns the node itself', () => {
        const root = new TrieNode('x');
        assert.equal(root.insert(), root);
        assert.equal(root.children, undefined);
    });

    it('supports non-string keys', () => {
        const root = new TrieNode<number>(0);
        const node = root.insert(1, 2, 3);
        assert.deepEqual(node.fullPath, [0, 1, 2, 3]);
        assert.equal(root.contains(1, 2), true);
        assert.equal(root.contains(2), false);
    });

    it('contains() checks prefixes relative to the node and throws on empty input', () => {
        const root = buildSample();
        assert.equal(root.contains('a'), true);
        assert.equal(root.contains('a', 'b', 'c'), true);
        assert.equal(root.contains('a', 'd'), true);
        assert.equal(root.contains('a', 'c'), false);
        assert.equal(root.contains('a', 'b', 'c', 'x'), false);
        assert.equal(root.contains('z'), false);
        assert.throws(() => root.contains(), /at least one element/);
    });

    it('seek() returns the deepest matched node and the unmatched remainder', () => {
        const root = buildSample();
        const r1 = root.seek('a', 'b', 'c');
        assert.equal(r1.found, true);
        assert.deepEqual(r1.ptr.fullPath, ['', 'a', 'b', 'c']);
        assert.deepEqual(r1.deviation, []);

        const r2 = root.seek('a', 'b', 'x', 'y');
        assert.equal(r2.found, false);
        assert.deepEqual(r2.ptr.fullPath, ['', 'a', 'b']);
        assert.deepEqual(r2.deviation, ['x', 'y']);

        const r3 = root.seek('nope');
        assert.equal(r3.found, false);
        assert.equal(r3.ptr, root);
        assert.deepEqual(r3.deviation, ['nope']);

        const r4 = root.seek();
        assert.equal(r4.found, true);
        assert.equal(r4.ptr, root);
        assert.deepEqual(r4.deviation, []);
    });

    it('ancestors() yields parents from nearest to root', () => {
        const root = buildSample();
        const { ptr: c } = root.seek('a', 'b', 'c');
        assert.deepEqual([...c.ancestors()].map((x) => x.key), ['b', 'a', '']);
        assert.deepEqual([...root.ancestors()], []);
    });

    it('traverse() visits every node exactly once in bfs and dfs order', () => {
        const root = buildSample();
        const bfs = [...root.traverse('bfs')].map((x) => x.fullPath.join('/'));
        assert.deepEqual(bfs, ['', '/a', '/e', '/a/b', '/a/d', '/a/b/c']);

        const dfs = [...root.traverse()].map((x) => x.fullPath.join('/'));
        // Stack based: the last inserted child is explored first.
        assert.deepEqual(dfs, ['', '/e', '/a', '/a/d', '/a/b', '/a/b/c']);
        assert.deepEqual([...root.traverse('dfs')].length, 6);
    });

    it('traverse() on a sub-node is scoped to that subtree', () => {
        const root = buildSample();
        const { ptr: a } = root.seek('a');
        assert.deepEqual([...a.traverse('bfs')].map((x) => x.key), ['a', 'b', 'd', 'c']);
    });
});
