////////////////////////////////////////////////
// Observer pattern building blocks (generic, knows nothing about pets).
// A Subject keeps a list of observers and tells them about every event it publishes.
// New behaviour (email nudges, achievements...) = attach another observer, the subject never changes.
////////////////////////////////////////////////

export interface Observer<E> {
    update(event: E): void | Promise<void>;
}

export class Subject<E> {
    private observers: Observer<E>[] = [];

    attach(observer: Observer<E>): void {
        if (!this.observers.includes(observer)) this.observers.push(observer);
    }

    detach(observer: Observer<E>): void {
        this.observers = this.observers.filter(o => o !== observer);
    }

    // Observers run one after another. One failing observer must not stop the others
    // (a broken log line shouldn't make the pet miss its health update), so errors are logged and swallowed.
    async notify(event: E): Promise<void> {
        for (const observer of [...this.observers]) {
            try {
                await observer.update(event);
            } catch (err) {
                console.error(`[observer] ${observer.constructor.name} failed:`, err);
            }
        }
    }
}
