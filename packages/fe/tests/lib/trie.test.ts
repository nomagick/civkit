import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TrieNode } from '@civkit/fe';

describe('TrieNode', () => {
    describe('constructor', () => {
        it('should create a node with key', () => {
            const node = new TrieNode('a');

            assert.strictEqual(node.key, 'a');
            assert.strictEqual(node.parent, null);
            assert.strictEqual(node.payload, undefined);
        });

        it('should create a node with key and payload', () => {
            const payload = { value: 42 };
            const node = new TrieNode('a', payload);

            assert.strictEqual(node.key, 'a');
            assert.strictEqual(node.payload, payload);
        });
    });

    describe('isLeaf', () => {
        it('should return true for node without children', () => {
            const node = new TrieNode('a');

            assert.strictEqual(node.isLeaf, true);
        });

        it('should return true for node with empty children map', () => {
            const node = new TrieNode('a');
            node.children = new Map();

            assert.strictEqual(node.isLeaf, true);
        });

        it('should return false for node with children', () => {
            const node = new TrieNode('a');
            node.children = new Map();
            node.children.set('b', new TrieNode('b'));

            assert.strictEqual(node.isLeaf, false);
        });
    });

    describe('insert', () => {
        it('should insert single element', () => {
            const root = new TrieNode('root');

            const leaf = root.insert('a');

            assert.strictEqual(leaf.key, 'a');
            assert.strictEqual(leaf.parent, root);
            assert.strictEqual(root.children?.has('a'), true);
        });

        it('should insert multiple elements', () => {
            const root = new TrieNode('root');

            const leaf = root.insert('a', 'b', 'c');

            assert.strictEqual(leaf.key, 'c');
            assert.strictEqual(root.children?.has('a'), true);
            assert.strictEqual(root.children?.get('a')?.children?.has('b'), true);
            assert.strictEqual(root.children?.get('a')?.children?.get('b')?.children?.has('c'), true);
        });

        it('should return same node when inserting empty series', () => {
            const root = new TrieNode('root');

            const result = root.insert();

            assert.strictEqual(result, root);
        });

        it('should reuse existing nodes', () => {
            const root = new TrieNode('root');

            const leaf1 = root.insert('a', 'b');
            const leaf2 = root.insert('a', 'b');

            assert.strictEqual(leaf1, leaf2);
        });

        it('should create branching paths', () => {
            const root = new TrieNode('root');

            root.insert('a', 'b', 'c');
            root.insert('a', 'b', 'd');
            root.insert('a', 'e');

            assert.strictEqual(root.children?.size, 1);
            assert.strictEqual(root.children?.get('a')?.children?.size, 2);
            assert.strictEqual(root.children?.get('a')?.children?.get('b')?.children?.size, 2);
        });

        it('should work with different key types', () => {
            const root = new TrieNode<number>(0);

            const leaf = root.insert(1, 2, 3);

            assert.strictEqual(leaf.key, 3);
            assert.strictEqual(root.contains(1, 2, 3), true);
        });
    });

    describe('contains', () => {
        it('should return true for existing series', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c');

            assert.strictEqual(root.contains('a', 'b', 'c'), true);
        });

        it('should return false for non-existing series', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c');

            assert.strictEqual(root.contains('a', 'b', 'd'), false);
        });

        it('should return true for partial series', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c');

            assert.strictEqual(root.contains('a', 'b'), true);
        });

        it('should throw error for empty series', () => {
            const root = new TrieNode('root');

            assert.throws(() => root.contains(), /Trie series must have at least one element/);
        });

        it('should return false for non-existing first element', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b');

            assert.strictEqual(root.contains('x', 'y'), false);
        });
    });

    describe('seek', () => {
        it('should find existing series', () => {
            const root = new TrieNode('root');
            const leaf = root.insert('a', 'b', 'c');
            leaf.payload = { value: 42 };

            const result = root.seek('a', 'b', 'c');

            assert.strictEqual(result.found, true);
            assert.strictEqual(result.ptr, leaf);
            assert.deepStrictEqual(result.payload, { value: 42 });
            assert.deepStrictEqual(result.deviation, []);
        });

        it('should return deviation for non-existing series', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b');

            const result = root.seek('a', 'b', 'c', 'd');

            assert.strictEqual(result.found, false);
            assert.deepStrictEqual(result.deviation, ['c', 'd']);
        });

        it('should return current node for empty series', () => {
            const root = new TrieNode('root');
            root.payload = { value: 'root-payload' };

            const result = root.seek();

            assert.strictEqual(result.found, true);
            assert.strictEqual(result.ptr, root);
            assert.deepStrictEqual(result.payload, { value: 'root-payload' });
        });

        it('should return deviation at first element if not found', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b');

            const result = root.seek('x', 'y');

            assert.strictEqual(result.found, false);
            assert.strictEqual(result.ptr, root);
            assert.deepStrictEqual(result.deviation, ['x', 'y']);
        });

        it('should handle partial matches', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c', 'd');

            const result = root.seek('a', 'b');

            assert.strictEqual(result.found, true);
            assert.strictEqual(result.ptr.key, 'b');
        });
    });

    describe('fullPath', () => {
        it('should return path from root to leaf', () => {
            const root = new TrieNode('root');
            const leaf = root.insert('a', 'b', 'c');

            const path = leaf.fullPath;

            assert.deepStrictEqual(path, ['root', 'a', 'b', 'c']);
        });

        it('should return single element for root', () => {
            const root = new TrieNode('root');

            const path = root.fullPath;

            assert.deepStrictEqual(path, ['root']);
        });

        it('should work for intermediate nodes', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c');

            const intermediate = root.children?.get('a')?.children?.get('b');
            const path = intermediate?.fullPath;

            assert.deepStrictEqual(path, ['root', 'a', 'b']);
        });
    });

    describe('ancestors', () => {
        it('should iterate through ancestors', () => {
            const root = new TrieNode('root');
            const leaf = root.insert('a', 'b', 'c');

            const ancestors = Array.from(leaf.ancestors());

            assert.strictEqual(ancestors.length, 3);
            assert.strictEqual(ancestors[0].key, 'b');
            assert.strictEqual(ancestors[1].key, 'a');
            assert.strictEqual(ancestors[2].key, 'root');
        });

        it('should return empty for root node', () => {
            const root = new TrieNode('root');

            const ancestors = Array.from(root.ancestors());

            assert.strictEqual(ancestors.length, 0);
        });

        it('should return single ancestor for direct child', () => {
            const root = new TrieNode('root');
            const child = root.insert('a');

            const ancestors = Array.from(child.ancestors());

            assert.strictEqual(ancestors.length, 1);
            assert.strictEqual(ancestors[0], root);
        });
    });

    describe('traverse', () => {
        it('should traverse in DFS mode by default', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b');
            root.insert('c', 'd');

            const nodes = Array.from(root.traverse());
            const keys = nodes.map(n => n.key);

            assert.strictEqual(keys[0], 'root');
        });

        it('should traverse in BFS mode', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b');
            root.insert('c', 'd');

            const nodes = Array.from(root.traverse('bfs'));
            const keys = nodes.map(n => n.key);

            assert.strictEqual(keys[0], 'root');
            assert.strictEqual(keys[1], 'a');
            assert.strictEqual(keys[2], 'c');
        });

        it('should visit all nodes', () => {
            const root = new TrieNode(0);
            root.insert(1, 2, 3);
            root.insert(1, 4);
            root.insert(5);

            const nodes = Array.from(root.traverse('bfs'));

            assert.strictEqual(nodes.length, 6);
        });

        it('should handle single node', () => {
            const root = new TrieNode('root');

            const nodes = Array.from(root.traverse());

            assert.strictEqual(nodes.length, 1);
            assert.strictEqual(nodes[0], root);
        });

        it('should handle linear chain', () => {
            const root = new TrieNode('root');
            root.insert('a', 'b', 'c', 'd');

            const nodes = Array.from(root.traverse('dfs'));

            assert.strictEqual(nodes.length, 5);
        });
    });

    describe('parent relationship', () => {
        it('should maintain parent-child relationships', () => {
            const root = new TrieNode('root');
            const leaf = root.insert('a', 'b', 'c');

            assert.strictEqual(leaf.parent?.key, 'b');
            assert.strictEqual(leaf.parent?.parent?.key, 'a');
            assert.strictEqual(leaf.parent?.parent?.parent?.key, 'root');
            assert.strictEqual(leaf.parent?.parent?.parent?.parent, null);
        });
    });
});
