import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, Emits } from '@civkit/fe';

class TaskPicked extends CustomEvent<number> { }

describe('Emits', () => {
    it('declares events into static events, inheriting and adding to a base class\'s', () => {
        @Emits({ taskPicked: CustomEvent<number>, closed: Event })
        class Base extends CivComponent { }

        @Emits({ taskPicked: [TaskPicked, ErrorEvent] })
        @Emits({ opened: Event })
        class Sub extends Base { }

        assert.deepEqual(Object.keys(Base.events).sort(), ['closed', 'taskPicked']);
        assert.equal(Base.events.taskPicked, CustomEvent);
        assert.deepEqual(Sub.events.taskPicked, [CustomEvent, TaskPicked, ErrorEvent]);
        assert.deepEqual(Object.keys(Sub.events).sort(), ['opened', 'taskPicked']);
        assert.equal(Sub.events.closed, Event);
        assert.deepEqual(CivComponent.events, {});
    });
});
