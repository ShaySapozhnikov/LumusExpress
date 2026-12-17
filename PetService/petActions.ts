////////////////////////////////////////////////
// Pet actions shared by the website and the Mac app API Bidorectional
////////////////////////////////////////////////

import {getCurrentPet, createPet, LivingPetExistsError} from '../dbServices/petRepository';

import type {PetDoc} from '../typeModels/lumusModels';

import {parsePetName} from './reportValidation';

import {liveHub} from '../LiveService/LiveHub';

export type HatchResult = {ok: true; pet: PetDoc} | {ok: false; status: 400 | 409; error: string};

// The db doesn't enforce "one living pet per account", so check here.
export async function hatchPet(accountId: string, rawName: unknown): Promise<HatchResult> {
    const name = parsePetName(rawName); // clean up

    if (!name.ok) return {ok: false, status: 400, error: name.error};

    const current = await getCurrentPet(accountId);

    if (current && !current.diedAt) return {ok: false, status: 409, error: 'You already have a living pet.'};


    try {
        const pet = await createPet(accountId, name.value);
        liveHub.notifyPetChanged(accountId); // open dashboards and Macs see the new egg at once
        return {ok: true, pet};
    } catch (err) {
        // two hatches at the same moment: the db index lets only one through
        if (err instanceof LivingPetExistsError) return {ok: false, status: 409, error: 'You already have a living pet.'};
        throw err;
    }
}


//later add more action here 