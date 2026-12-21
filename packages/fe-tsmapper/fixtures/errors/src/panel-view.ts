import { CivComponent, Reactive } from '@civkit/fe';

export class Panel extends CivComponent {
    @Reactive
    title = 'p';
}

export class OtherPanel extends CivComponent {
    @Reactive
    other = 1;
}
