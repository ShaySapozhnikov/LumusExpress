require('ts-node/register'); // lets plain `node <file>` load the TypeScript sources
const {test}: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const {pendingDelta, applyDelta, START_HEALTH}: typeof import('../PetService/petRules') = require('../PetService/petRules');

// Simulates what PetHealthObserver does for one hour, with `applied` held in memory like the db row.
function simulate() {
    let applied: {petId: string; productiveMinutes: number; distractingMinutes: number} | null = null;
    let health = START_HEALTH;
    return {
        get health() { return health; },
        send(report: {productiveMinutes: number; distractingMinutes: number}, petId = 'pet1') {
            const delta = pendingDelta(report, applied, petId);
            if (delta !== 0) { // the compare-and-set
                applied = {petId, productiveMinutes: report.productiveMinutes, distractingMinutes: report.distractingMinutes};
                health = applyDelta(health, delta);
            }
        }
    };
}

test('F6: exact re-send and streak-only re-send do not change health again', () => {
    const hour = simulate();
    hour.send({productiveMinutes: 0, distractingMinutes: 20});
    assert.equal(hour.health, 60);
    hour.send({productiveMinutes: 0, distractingMinutes: 20}); // identical retry
    assert.equal(hour.health, 60);
    hour.send({productiveMinutes: 0, distractingMinutes: 20}); // same minutes, only the streak differs
    assert.equal(hour.health, 60);
});

test('a growing hour adds only the missing minutes', () => {
    const hour = simulate();
    hour.send({productiveMinutes: 0, distractingMinutes: 10});
    hour.send({productiveMinutes: 0, distractingMinutes: 30});
    assert.equal(hour.health, 80 - 30);
});

test('minutes applied to an older pet are not subtracted from a new pet', () => {
    assert.equal(pendingDelta({productiveMinutes: 4, distractingMinutes: 0},
        {petId: 'old', productiveMinutes: 4, distractingMinutes: 0}, 'new'), 1);
});
