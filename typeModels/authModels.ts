// Field names match the existing AdminUsers documents in MongoDB exactly (userName, hashedPassword).
export type AdminUsers = {
    adminRole:string
    userName: string,
    adminEmail: string,
    hashedPassword: string
    active:boolean,
}




