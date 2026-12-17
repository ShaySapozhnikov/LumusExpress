////////////////////////////////////////////////
// LiveHub: 
// 
//  1)  every open WebSocket, grouped by account. 
//  2)  load pet data by account ID
//  3)  verfiy session token + use CRF
//  4)  send updated data to the web Client and app client
//  5)  catch race conditons -- needs in future fix if converting this to golang etc

// note for future developer.
//   web     a signed-in dashboard tab (/live). Gets the pet + Today cards as rendered HTML.
//   device  a paired Mac app (/api/v1/live). Gets the PetView JSON API. -- still needs docs

// device connects to server ws:// etc etc


// Call petChanged(accountId) it is cheap when nobody is listening litarly does nothing woooooo delay fixed .


////////////////////////////////////////////////

import {WebSocket} from 'ws';

import {getCurrentPet} from '../dbServices/petRepository';

import {findAccountIdBySessionToken} from '../dbServices/sessionRepository';


import {toPetView} from '../PetService/petView';

import {renderLiveCards} from '../WebService/homeView';


export type WebClient = {kind: 'web'; socket: WebSocket; accountId: string; sessionToken: string; csrfToken: string};

export type DeviceClient = {kind: 'device'; socket: WebSocket; accountId: string; deviceId: string; token: string};


export type LiveClient = WebClient | DeviceClient;


// close codes the clients understand (4000-4999 are free for applications)
export const CLOSE_SIGNED_OUT = 4001;

// enough for many tabs and Macs; stops one account from holding thousands of 
// sockets open lets not kill our cheap server lol


export const MAX_SOCKETS_PER_ACCOUNT = 20;


// object socket creation made easy 

export class LiveHub {
    private readonly byAccount = new Map<string, Set<LiveClient>>();

    /** Registers a client; false when the account already has too many open sockets. */

    add(client: LiveClient): boolean {

        const clients = this.byAccount.get(client.accountId) ?? new Set<LiveClient>();

        if (clients.size >= MAX_SOCKETS_PER_ACCOUNT) return false;


        //{kind: 'web', socket: ws, accountId, sessionToken, csrfToken: cookies[CSRF_COOKIE] ?? ''}
        clients.add(client); // adding the same object twice should have no effect here i double cheaked -shay

        this.byAccount.set(client.accountId, clients);

        return true;
    }

    remove(client: LiveClient): void {
        const clients = this.byAccount.get(client.accountId);

        if (!clients) return;

        clients.delete(client);
        
        if (clients.size === 0) this.byAccount.delete(client.accountId);
    }

    // ammount of sokets open 
    count(accountId: string): number {
        return this.byAccount.get(accountId)?.size ?? 0;
    }


   // stop getting the owner's pet at once, not at its next reconnect.
    closeDevice(accountId: string, deviceId: string): void {

        for (const client of this.byAccount.get(accountId) ?? []) {
            if (client.kind === 'device' && client.deviceId === deviceId) client.socket.close(CLOSE_SIGNED_OUT, 'Device removed.');
        }
    }



    /** Pushes the account's current pet to every open socket of that account. */
    async petChanged(accountId: string): Promise<void> {

        // scrape current connections with account id 
        // soft copy to array 
        // ReadyState:
        // connecting == 0 // might need to add buffer time here to be tls safe test this issue later if given time.
        // OPEN == 1
        // Closing == 2 // fixed async bug here - Shay
        // Closed == 3

        // filter by open only 
        const clients = [...(this.byAccount.get(accountId) ?? [])].filter(c => c.socket.readyState === WebSocket.OPEN);
        ///
        // type safe verrfied wooooo!  not sure if its thread safe? 
        // {
        //   kind: 'web',
        //   socket: <WebSocket object>,
        //   accountId: 'HASH',
        //   sessionToken: 'HASH',
        //   csrfToken: 'HASH'
        // }
        ///
        if (clients.length === 0) return; // no connections exist no need to throw errror

        
        const pet = await getCurrentPet(accountId);



        // petId: pet.petId,
        // name: pet.name,
        // health: Math.round(pet.health * 100) / 100,
        // mood: petMood(pet),
        // bornAt: pet.bornAt.toISOString(),
        // diedAt: pet.diedAt ? pet.diedAt.toISOString() : null,
        // aliveSeconds: aliveSeconds(pet, now)
        // 
        const devicePayload = JSON.stringify({type: 'pet', pet: pet ? toPetView(pet) : null}); 


        //pass the crf token for each tab

        const cardsByToken = new Map<string, Promise<string>>();
        for (const client of clients) {
            if (client.kind === 'device') {
                client.socket.send(devicePayload); // send the updated pet data  to app
                continue; //stop loop still buggy might be an asyc race issue -- when updateing pets 
            }

            // expired session stops getting the pet double check condition 
            if (await findAccountIdBySessionToken(client.sessionToken) !== accountId) {
                client.socket.close(CLOSE_SIGNED_OUT, 'Signed out.');
                continue;
            }


            
            let cards = cardsByToken.get(client.csrfToken); // recall check with verfication <security update!>

            if (!cards) {

                //store render the information
                cards = renderLiveCards(accountId, client.csrfToken).then(c => JSON.stringify({type: 'cards', ...c}));

                cardsByToken.set(client.csrfToken, cards); // remeber for other tabs etc
            }
            client.socket.send(await cards); // finaly send to web
        }
    }

    /** Same as petChanged, but never throws: a failed push must not fail the request that caused it. */
    notifyPetChanged(accountId: string): void {
        this.petChanged(accountId).catch(err => console.error('[live] push failed:', err));
    }
}

export const liveHub = new LiveHub();
