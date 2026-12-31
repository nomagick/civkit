import 'reflect-metadata';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import nodeSchedule from 'node-schedule';
import { container as rootContainer, singleton } from 'tsyringe';

import { AbstractScheduleService } from '@civkit/schedule';
import { AsyncService } from '@civkit/core/async-service';

type LogRec = { level: string; message: string; data: any; };

function recordingLogger() {
    const records: LogRec[] = [];
    const mk = (level: string) => (message: string, data?: any) => { records.push({ level, message, data }); };
    const logger: any = {
        records,
        error: mk('error'), warn: mk('warn'), info: mk('info'), debug: mk('debug'),
        fatal: mk('fatal'), trace: mk('trace'), log: mk('log'),
        child: () => logger,
    };

    return logger;
}

class ScheduleService extends AbstractScheduleService {
    container = rootContainer.createChildContainer();
    logger = recordingLogger();

    override init() {
        super.init();
        this.emit('ready');
    }
}

const nextMacroTask = () => new Promise<void>((resolve) => setImmediate(resolve));

// Every job ever created through a service, so that afterEach can cancel even untracked ones.
const createdJobs = new Set<nodeSchedule.Job>();
const origScheduleJob = nodeSchedule.scheduleJob;

async function readyService() {
    const svc = new ScheduleService();
    svc.init();
    await nextMacroTask();

    return svc;
}

function messages(svc: ScheduleService, level?: string) {
    return svc.logger.records.filter((x: LogRec) => !level || x.level === level).map((x: LogRec) => x.message);
}

const T0 = Date.UTC(2030, 0, 1, 0, 0, 0, 500);

before(() => {
    mock.method(nodeSchedule, 'scheduleJob', (...args: any[]) => {
        const job = (origScheduleJob as any).apply(nodeSchedule, args);
        if (job) {
            createdJobs.add(job);
        }

        return job;
    });
});

after(() => {
    mock.restoreAll();
});

afterEach(() => {
    // Cancel while timers are still mocked, so clearTimeout hits the right timer implementation.
    for (const job of [...createdJobs, ...Object.values(nodeSchedule.scheduledJobs)]) {
        job.cancel();
    }
    createdJobs.clear();
    mock.timers.reset();
});

describe('AbstractScheduleService basics', () => {
    it('is an AsyncService with an empty job map', async () => {
        const svc = await readyService();
        assert.ok(svc instanceof AsyncService);
        assert.equal(svc.serviceStatus, 'ready');
        assert.equal(svc.jobs.size, 0);
    });

    it('postpones schedule() calls made before init() has ticked', async () => {
        const svc = new ScheduleService();
        const fn = () => undefined;
        assert.equal(svc.schedule('early', '0 0 1 1 *', fn), undefined);
        assert.equal(svc.jobs.size, 0);
        svc.init();
        await nextMacroTask();
        await nextMacroTask();
        assert.ok(svc.jobs.get('early'));
        assert.equal(nodeSchedule.scheduledJobs['early'], svc.jobs.get('early'));
    });
});

describe('schedule() / cancel() / reschedule()', () => {
    let svc: ScheduleService;
    beforeEach(async () => {
        svc = await readyService();
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    });

    it('schedules a cron job, runs it on time and logs', async () => {
        const runs: Date[] = [];
        const job = svc.schedule('every-sec', '* * * * * *', (d) => { runs.push(d as Date); })!;
        assert.ok(job instanceof nodeSchedule.Job);
        assert.equal(job.name, 'every-sec');
        assert.equal(svc.jobs.get('every-sec'), job);
        assert.equal(job.nextInvocation()!.getTime(), T0 + 500);
        assert.ok(messages(svc, 'info').includes('Scheduling every-sec: * * * * * *'));

        mock.timers.tick(499);
        assert.equal(runs.length, 0);
        mock.timers.tick(1);
        assert.equal(runs.length, 1);
        mock.timers.tick(2000);
        assert.equal(runs.length, 3);
        assert.ok(messages(svc, 'info').includes('Scheduled job running: every-sec'));
    });

    it('accepts Date and object-literal rules', () => {
        const runs: string[] = [];
        svc.schedule('at-date', new Date(T0 + 1500), () => { runs.push('date'); });
        svc.schedule('obj', { second: 10 }, () => { runs.push('obj'); });
        mock.timers.tick(1500);
        assert.deepEqual(runs, ['date']);
        mock.timers.tick(8000);
        assert.deepEqual(runs, ['date', 'obj']);
    });

    it('logs a warning when the job throws', () => {
        const err = new Error('job boom');
        svc.schedule('fails', '* * * * * *', () => { throw err; });
        mock.timers.tick(500);
        const warn = svc.logger.records.find((x: LogRec) => x.level === 'warn')!;
        assert.equal(warn.message, 'Scheduled job failed: fails');
        assert.equal(warn.data.err, err);
        assert.equal(warn.data.name, 'fails');
    });

    it('logs a warning when an async job rejects', async () => {
        mock.timers.reset();
        const svc2 = svc;
        const done = new Promise<void>((resolve) => {
            svc2.schedule('rejects', new Date(Date.now() + 20), async () => {
                setImmediate(resolve);
                throw new Error('async boom');
            });
        });
        await done;
        await nextMacroTask();
        assert.ok(messages(svc2, 'warn').includes('Scheduled job failed: rejects'));
    });

    it('throws and logs on job name conflict', () => {
        svc.schedule('dup', '0 0 1 1 *', () => undefined);
        assert.throws(() => svc.schedule('dup', '0 0 1 1 *', () => undefined), { message: 'Job name conflict: dup' });
        assert.ok(messages(svc, 'error').includes('Job name conflict: dup'));
    });

    it('does not leave an orphan job behind on name conflict', () => {
        const original = svc.schedule('dup2', '* * * * * *', () => undefined)!;
        const runs: string[] = [];
        assert.throws(() => svc.schedule('dup2', '* * * * * *', () => { runs.push('orphan'); }));
        mock.timers.tick(500);
        assert.deepEqual(runs, []);
        svc.cancel('dup2');
        assert.equal(original.nextInvocation(), null);
    });

    it('fails cleanly for rules that never fire', () => {
        let ret: unknown;
        try {
            ret = svc.schedule('past', new Date(T0 - 1000), () => undefined);
        } catch (err) {
            assert.ok(!(err instanceof TypeError), `unexpected ${err}`);
        }
        assert.ok(!ret);
        assert.equal(svc.jobs.has('past'), false);
    });

    it('cancel() removes the job and stops it', () => {
        const runs: number[] = [];
        svc.schedule('c', '* * * * * *', () => { runs.push(1); });
        assert.equal(svc.cancel('c'), true);
        assert.equal(svc.jobs.has('c'), false);
        assert.equal(nodeSchedule.scheduledJobs['c'], undefined);
        mock.timers.tick(3000);
        assert.deepEqual(runs, []);
    });

    it('cancel() of an unknown job is a no-op', () => {
        assert.equal(svc.cancel('nope'), undefined);
    });

    it('cancelling the job directly drops it from the map and logs', () => {
        const job = svc.schedule('direct', '* * * * * *', () => undefined)!;
        job.cancel();
        assert.equal(svc.jobs.has('direct'), false);
        assert.ok(messages(svc, 'info').includes('Scheduled job cancelled: direct'));
    });

    it('reschedule() changes the rule of a known job', () => {
        const runs: number[] = [];
        const job = svc.schedule('r', '0 0 1 1 *', () => { runs.push(1); })!;
        const rescheduled = svc.reschedule('r', '* * * * * *');
        assert.equal(rescheduled, job);
        assert.equal(svc.jobs.get('r'), job);
        mock.timers.tick(500);
        assert.deepEqual(runs, [1]);
    });

    it('reschedule() throws for unknown jobs', () => {
        assert.throws(() => svc.reschedule('ghost', '* * * * * *'), { message: 'No such job: ghost' });
    });
});

describe('@Recurred decorator', () => {
    it('decorators() exposes a bound Recurred', async () => {
        const svc = await readyService();
        const { Recurred } = svc.decorators();
        assert.equal(typeof Recurred, 'function');
        assert.equal(typeof Recurred('* * * * * *'), 'function');
    });

    it('schedules a method on the container-resolved instance, named after the method by default', async () => {
        const svc = await readyService();
        const { Recurred } = svc.decorators();
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });

        @singleton()
        class Worker {
            calls: unknown[] = [];

            @Recurred('* * * * * *')
            tick() {
                this.calls.push(this);
            }

            @Recurred({ second: 30 }, { name: 'custom-name' })
            other() {
                return undefined;
            }
        }

        assert.equal(svc.jobs.size, 0);
        await nextMacroTask();
        assert.deepEqual([...svc.jobs.keys()].sort(), ['custom-name', 'tick']);

        const instance = svc.container.resolve(Worker);
        mock.timers.tick(500);
        assert.equal(instance.calls.length, 1);
        assert.equal(instance.calls[0], instance);
    });

    it('takes a method of an abstract class (typing)', () => {
        // Typed as the real decorator, so the compiler checks the same signature; it schedules nothing.
        const Recurred: ReturnType<AbstractScheduleService['Recurred']> = () => undefined;

        abstract class Base {
            @Recurred
            tick() {
                return this.name();
            }

            abstract name(): string;
        }
        assert.equal(typeof Base.prototype.tick, 'function');
    });
});
