// The health number shown to people must never contradict the mood (QA: "Health 40" next to a sad face).
require('ts-node/register'); // lets plain `node <file>` load the TypeScript sources
const {test}: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const {displayHealth, toPetView}: typeof import('../PetService/petView') = require('../PetService/petView');
const {moodFor}: typeof import('../PetService/petRules') = require('../PetService/petRules');
import type {PetDoc} from '../typeModels/lumusModels';

function pet(health: number, diedAt: Date | null = null): PetDoc {
    return {petId: 'p1', accountId: 'a1', name: 'Pip', health, bornAt: new Date(0), diedAt,
            distractingStreakMinutes: 0, updatedAt: new Date(0)};
}

test('rounds down so the number agrees with the mood thresholds', () => {
    assert.equal(displayHealth(pet(39.75)), 39);   // sad, shows 39 (not 40)
    assert.equal(moodFor(39.75, 0), 'sad');
    assert.equal(displayHealth(pet(74.75)), 74);   // content, shows 74 (not 75)
    assert.equal(moodFor(74.75, 0), 'content');
    assert.equal(displayHealth(pet(75)), 75);
});

test('a living pet never shows 0, a dead one always does', () => {
    assert.equal(displayHealth(pet(0.25)), 1);
    assert.equal(displayHealth(pet(0, new Date())), 0);
});

test('the app gets the exact health (2 decimals) so it continues from the server value', () => {
    assert.equal(toPetView(pet(39.75)).health, 39.75);
    assert.equal(toPetView(pet(74.6)).mood, 'content');
});
