import { Greeter } from './greeter.ets';

const util = await import('./util.ets');
console.log(new Greeter().greet());
console.log(Greeter.template);
console.log(util.shout('dynamic'));
