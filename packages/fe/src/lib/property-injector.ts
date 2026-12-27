import 'reflect-metadata';

/**
 * What a DI container is to civ-fe: anything that can resolve a token to an instance, which is all
 * `tsyringe`'s `container` is used for here. civ-fe does not depend on tsyringe itself.
 */
export interface DIContainer {
    resolve<T>(token: any): T;
}

export type InjectionToken<T = any> = (new (...args: any[]) => T) | string | symbol | { [k: string]: any; } | T;

/**
 * Mints an `@InjectProperty(token?)` decorator bound to a container, for property injection into classes the
 * container does not construct (Coercible DTOs and the like). The token defaults to the property's declared type
 * (via `reflect-metadata`'s `design:type`). The instance is resolved once, when the class is defined, and set on the
 * prototype.
 */
export function propertyInjectorFactory(container: DIContainer) {

    return function injectionDecorator<T = any>(token?: InjectionToken<T>) {
        return function injectionDecoratorFunc(tgt: any, key: string | symbol) {
            const result = container.resolve<T>(token || Reflect.getMetadata('design:type', tgt, key));
            Object.defineProperty(tgt, key, { value: result });

            return;
        };
    };
}

export function DefineProperty(desc: PropertyDescriptor) {
    return function definePropertyDecorator(
        tgt: any, key: string | symbol, originalDescriptor?: PropertyDescriptor
    ) {
        if (originalDescriptor) {
            throw new Error('Invalid use of DefineProperty decorator: it cannot be used on a method or getter/setter.');
        }

        Object.defineProperty(tgt, key, desc);

        return;
    };
}

export function SetOnPrototype(value: any) {
    return DefineProperty({ value, enumerable: true, writable: true, configurable: true });
}
