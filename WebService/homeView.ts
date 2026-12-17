////////////////////////////////////////////////
// homeView:  (user, pet, today) and renders its live cards.
// Shared by AccountPages (the /home page) and LiveService (the same cards pushed over the
// /live WebSocket), so the page and its live updates can never disagree.
// Template variable names follow docs/LUMUS_SPEC.md section 4.
////////////////////////////////////////////////

import nunjucks from 'nunjucks';

import {getCurrentPet} from '../dbServices/petRepository';

import {getRecentReports} from '../dbServices/activityRepository';

import type {PublicUser, PetDoc, ActivityReportDoc} from '../typeModels/lumusModels';

import {aliveSeconds, displayHealth, formatAliveFor, petMood} from '../PetService/petView';

import {avatarUrl} from '../StorageService/StorageService';


function memberSince(user: PublicUser): string {
    if (!user.createdAt) return '';
    return user.createdAt.toLocaleDateString('en-US', {month: 'long', year: 'numeric', timeZone: 'UTC'});
}


// never includes the password (PublicUser doesn't have it) or the account id
export function userView(user: PublicUser) {
    return {
        displayName: user.displayName || user.username,
        email: user.email,
        avatarUrl: avatarUrl(user.avatarKey),
        memberSince: memberSince(user)
    };
}

export function petView(pet: PetDoc) {
    return {
        name: pet.name,
        health: displayHealth(pet),
        mood: petMood(pet),
        aliveFor: formatAliveFor(aliveSeconds(pet)),
        bornAt: pet.bornAt.toISOString(),
        isDead: pet.diedAt !== null
    };
}

// sums the last 24 hours of reports from all devices top 5 kept 
export function todayView(reports: ActivityReportDoc[]) {
    const byDomain = new Map<string, number>();

    let productiveMinutes = 0;
    let distractingMinutes = 0;

    for (const report of reports) {
        productiveMinutes += report.productiveMinutes;
        distractingMinutes += report.distractingMinutes;
        for (const {domain, minutes} of report.topDistractions) {
            byDomain.set(domain, (byDomain.get(domain) ?? 0) + minutes);
        }
    }
    const topDistractions = [...byDomain.entries()]
        .map(([domain, minutes]) => ({domain, minutes}))
        .sort((a, b) => b.minutes - a.minutes)
        .slice(0, 5); // keep top

    return {productiveMinutes, distractingMinutes, topDistractions};
}



// the pet and today data of one account
export async function dashboardData(accountId: string) {
    const [pet, reports] = await Promise.all([getCurrentPet(accountId), getRecentReports(accountId, 24)]);
    return {pet: pet ? petView(pet) : null, today: todayView(reports)};
}



// The two live cards as HTML.
// csrfToken is the browser's own token, needed by the hatch form inside the pet card.
export async function renderLiveCards(accountId: string, csrfToken: string): Promise<{petCard: string; todayCard: string}> {
    const {pet, today} = await dashboardData(accountId);
    return {
        petCard: nunjucks.render('partials/home-pet-card.njk', {pet, csrfToken, formError: ''}),
        todayCard: nunjucks.render('partials/home-today-card.njk', {today})
    };
}
