/**
 * The few helpers Draw This! needs, es-toolkit style. Drawdy's marketplace
 * build only lets an extension import `@drawdy/driver-protocol`, so they live
 * here instead of coming from npm.
 */

export const isDefined = <T>(x: T | null | undefined): x is T => x != null;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls `fn` once calls stop for `ms`, with the last call's arguments. */
export const debounce = <A extends unknown[]>(fn: (...args: A) => void, ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (...args: A): void => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
};

/**
 * Runs async jobs one at a time, in order. A failing job does not stop the
 * ones queued after it.
 */
export const serial = () => {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(job: () => Promise<T>): Promise<T> => {
        const run = tail.then(job, job);
        tail = run.catch(() => undefined);
        return run;
    };
};
