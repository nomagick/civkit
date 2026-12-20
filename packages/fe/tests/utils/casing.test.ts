import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toKebabCase, kebabCaseToCamelCase } from '@civkit/fe/casing';

describe('toKebabCase', () => {
    it('should convert camelCase to kebab-case', () => {
        assert.strictEqual(toKebabCase('camelCase'), 'camel-case');
        assert.strictEqual(toKebabCase('myVariableName'), 'my-variable-name');
    });

    it('should convert PascalCase to kebab-case', () => {
        assert.strictEqual(toKebabCase('PascalCase'), 'pascal-case');
        assert.strictEqual(toKebabCase('MyClassName'), 'my-class-name');
    });

    it('should handle snake_case', () => {
        assert.strictEqual(toKebabCase('snake_case'), 'snake-case');
        assert.strictEqual(toKebabCase('my_variable_name'), 'my-variable-name');
    });

    it('should handle spaces', () => {
        assert.strictEqual(toKebabCase('hello world'), 'hello-world');
        assert.strictEqual(toKebabCase('multiple   spaces'), 'multiple-spaces');
    });

    it('should handle numbers', () => {
        assert.strictEqual(toKebabCase('test123'), 'test-123');
        assert.strictEqual(toKebabCase('123test'), '123-test');
        assert.strictEqual(toKebabCase('test123value'), 'test-123-value');
    });

    it('should handle mixed numbers and letters', () => {
        assert.strictEqual(toKebabCase('version2Update'), 'version-2-update');
        assert.strictEqual(toKebabCase('iOS10Update'), 'i-os-10-update');
    });

    it('should handle uppercase sequences', () => {
        assert.strictEqual(toKebabCase('HTTPSConnection'), 'httpsconnection');
        assert.strictEqual(toKebabCase('XMLParser'), 'xmlparser');
    });

    it('should remove leading and trailing hyphens', () => {
        assert.strictEqual(toKebabCase('-leading'), 'leading');
        assert.strictEqual(toKebabCase('trailing-'), 'trailing');
        assert.strictEqual(toKebabCase('--both--'), 'both');
    });

    it('should normalize multiple hyphens', () => {
        assert.strictEqual(toKebabCase('multiple---hyphens'), 'multiple-hyphens');
        assert.strictEqual(toKebabCase('test--value'), 'test-value');
    });

    it('should handle already kebab-case strings', () => {
        assert.strictEqual(toKebabCase('already-kebab-case'), 'already-kebab-case');
        assert.strictEqual(toKebabCase('kebab-case-string'), 'kebab-case-string');
    });

    it('should handle empty string', () => {
        assert.strictEqual(toKebabCase(''), '');
    });

    it('should handle single character', () => {
        assert.strictEqual(toKebabCase('a'), 'a');
        assert.strictEqual(toKebabCase('A'), 'a');
    });

    it('should handle single word', () => {
        assert.strictEqual(toKebabCase('hello'), 'hello');
        assert.strictEqual(toKebabCase('HELLO'), 'hello');
    });

    it('should handle mixed separators', () => {
        assert.strictEqual(toKebabCase('my_variable Name'), 'my-variable-name');
        assert.strictEqual(toKebabCase('test_Case String'), 'test-case-string');
    });

    it('should convert to lowercase', () => {
        assert.strictEqual(toKebabCase('UPPERCASE'), 'uppercase');
        assert.strictEqual(toKebabCase('MixedCASE'), 'mixed-case');
    });

    it('should handle complex real-world examples', () => {
        assert.strictEqual(toKebabCase('ComponentName'), 'component-name');
        assert.strictEqual(toKebabCase('myHTTPServer2'), 'my-httpserver-2');
        assert.strictEqual(toKebabCase('parseHTML5Document'), 'parse-html-5-document');
        assert.strictEqual(toKebabCase('iOS_AppDelegate'), 'i-os-app-delegate');
    });

    it('should handle consecutive numbers', () => {
        assert.strictEqual(toKebabCase('test123456'), 'test-123456');
        assert.strictEqual(toKebabCase('version99Beta'), 'version-99-beta');
    });

    it('should handle numbers at start', () => {
        assert.strictEqual(toKebabCase('2ndPlace'), '2-nd-place');
        assert.strictEqual(toKebabCase('1stItem'), '1-st-item');
    });
});

describe('kebabCaseToCamelCase', () => {
    it('should convert kebab-case to camelCase', () => {
        assert.strictEqual(kebabCaseToCamelCase('kebab-case'), 'kebabCase');
        assert.strictEqual(kebabCaseToCamelCase('my-variable-name'), 'myVariableName');
    });

    it('should handle single words', () => {
        assert.strictEqual(kebabCaseToCamelCase('hello'), 'hello');
        assert.strictEqual(kebabCaseToCamelCase('world'), 'world');
    });

    it('should handle already camelCase strings', () => {
        assert.strictEqual(kebabCaseToCamelCase('camelCase'), 'camelCase');
        assert.strictEqual(kebabCaseToCamelCase('myVariableName'), 'myVariableName');
    });

    it('should handle leading hyphens (PascalCase)', () => {
        assert.strictEqual(kebabCaseToCamelCase('-webkit-transform'), 'WebkitTransform');
        assert.strictEqual(kebabCaseToCamelCase('-moz-border-radius'), 'MozBorderRadius');
    });

    it('should handle multiple consecutive hyphens', () => {
        assert.strictEqual(kebabCaseToCamelCase('foo--bar'), 'foo-Bar');
    });

    it('should convert hyphens followed by numbers', () => {
        assert.strictEqual(kebabCaseToCamelCase('version-2-update'), 'version-2Update');
        assert.strictEqual(kebabCaseToCamelCase('html-5'), 'html-5');
    });

    it('should handle trailing hyphens', () => {
        assert.strictEqual(kebabCaseToCamelCase('trailing-'), 'trailing-');
    });

    it('should handle empty string', () => {
        assert.strictEqual(kebabCaseToCamelCase(''), '');
    });

    it('should be case-insensitive for the character after hyphen', () => {
        assert.strictEqual(kebabCaseToCamelCase('foo-bar'), 'fooBar');
        assert.strictEqual(kebabCaseToCamelCase('foo-Bar'), 'fooBar');
    });
});
