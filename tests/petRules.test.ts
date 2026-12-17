require('ts-node/register'); // lets plain `node <file>` load the TypeScript sources
const {test}: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const {
    START_HEALTH, clampHealth, healthDeltaFor, reportDelta, applyDelta, moodFor
}: typeof import('../PetService/petRules') = require('../PetService/petRules');

test('start health is 80', () => assert.equal(START_HEALTH, 80));

test('healthDeltaFor: productive +0.25, distracting -1, neutral ignored', () => {
    assert.equal(healthDeltaFor({productiveMinutes: 4, distractingMinutes: 0}), 1);
    assert.equal(healthDeltaFor({productiveMinutes: 0, distractingMinutes: 20}), -20);
    assert.equal(healthDeltaFor({productiveMinutes: 10, distractingMinutes: 10}), -7.5);
    assert.equal(healthDeltaFor({productiveMinutes: 0, distractingMinutes: 0}), 0);
});

test('clampHealth bounds to 0..100', () => {
    assert.equal(clampHealth(-5), 0);
    assert.equal(clampHealth(105), 100);
    assert.equal(clampHealth(42.5), 42.5);
    assert.equal(applyDelta(99, 10), 100);
    assert.equal(applyDelta(3, -10), 0);
    assert.equal(applyDelta(80, -10), 70);
});

test('reportDelta: first report counts fully, resend counts only the difference', () => {
    const r = {productiveMinutes: 0, distractingMinutes: 20};
    assert.equal(reportDelta(r, null), -20);
    assert.equal(reportDelta(r, r), 0);
    assert.equal(reportDelta({productiveMinutes: 0, distractingMinutes: 30}, r), -10);
    assert.equal(reportDelta({productiveMinutes: 0, distractingMinutes: 10}, r), 10);
});

test('moodFor: dead at 0 (and wins over mad streak)', () => {
    assert.equal(moodFor(0, 0), 'dead');
    assert.equal(moodFor(0, 99), 'dead');
});

test('moodFor: mad when streak >= 15, wins over sad/content/happy', () => {
    assert.equal(moodFor(90, 15), 'mad');
    assert.equal(moodFor(10, 20), 'mad');
    assert.equal(moodFor(90, 14), 'happy');
});

test('moodFor: sad below 40', () => {
    assert.equal(moodFor(39.9, 0), 'sad');
    assert.equal(moodFor(1, 0), 'sad');
    assert.equal(moodFor(40, 0), 'content');
});

test('moodFor: content below 75, happy otherwise', () => {
    assert.equal(moodFor(74.9, 0), 'content');
    assert.equal(moodFor(75, 0), 'happy');
    assert.equal(moodFor(100, 0), 'happy');
    assert.equal(moodFor(80, 0), 'happy');
});
