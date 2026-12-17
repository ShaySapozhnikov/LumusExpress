/**
 * Creates (or refreshes) a ready-to-use demo account, so a demo doesn't depend on email delivery.
 *
 *   npm run seed:demo
 *   DEMO_EMAIL=me@example.com DEMO_PASSWORD=secret123 npm run seed:demo
 *
 * The account is email/password, already verified, and gets a living pet if it has none.
 * Running it again is safe: it resets the password and keeps the existing pet.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { db, mongoClient } from '../dbServices/mongoClient';
import { createUser } from '../userService/userServiceFunctions';
import { getCurrentPet, createPet } from '../dbServices/petRepository';
import { passwordProblem, BCRYPT_COST } from '../AuthService/security';

const email = (process.env.DEMO_EMAIL ?? 'demo@lumus.test').trim().toLowerCase();
const password = process.env.DEMO_PASSWORD ?? 'lumusdemo123';
const PET_NAME = 'Lumi';

async function main(): Promise<void> {
    const problem = passwordProblem(password);
    if (problem) throw new Error(`DEMO_PASSWORD: ${problem}`);

    const users = db.collection('users');
    let user = await users.findOne({ email }, { projection: { accountId: 1 } });

    if (!user) {
        await createUser({ email, authProvider: 'email', password, emailVerified: true });
        user = await users.findOne({ email }, { projection: { accountId: 1 } });
        if (!user) throw new Error('user was not created');
        console.log(`created ${email}`);
    } else {
        await users.updateOne({ email }, { $set: { password: await bcrypt.hash(password, BCRYPT_COST) } });
        console.log(`reset password for ${email}`);
    }

    // skip the email code step: that is the whole point of a demo account
    await users.updateOne({ email }, { $set: { emailVerified: true, displayName: 'Demo User' } });

    const accountId = user.accountId as string;
    const pet = await getCurrentPet(accountId);
    if (!pet || pet.diedAt) {
        await createPet(accountId, PET_NAME);
        console.log(`hatched ${PET_NAME}`);
    } else {
        console.log(`pet ${pet.name} already alive`);
    }

    console.log(`\nSign in at http://localhost:${process.env.PORT ?? 3000}/get-started`);
    console.log(`  email:    ${email}\n  password: ${password}`);
}

main()
    .catch((err) => { console.error('seed-demo failed:', err); process.exitCode = 1; })
    .finally(() => mongoClient.close());
