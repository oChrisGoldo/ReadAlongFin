import { test } from 'node:test'
import assert from 'node:assert/strict'
import { letterOf } from '../../src/authors.js'

test('the letter to look for an author under', () => {
    for (const [name, want] of [['Andy Weir', 'A'], ['Émile Zola', 'E'], ['pirateaba', 'P'], ['"Weird Al"', 'W'], ['50 Cent', '#'], ['夏目漱石', '#'], ['', '#'], ['Øyvind', '#']]) assert.equal(letterOf(name), want, name)
})
