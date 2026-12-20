
const elementProto: any = Element.prototype;
const moveFunc: <T extends Node>(this: T, node: Node, anchor: Node | null) => T =
    'moveBefore' in elementProto ? elementProto.moveBefore : elementProto.insertBefore;

export function teleport(elem: Element, target = document.body, reference: Node | null = null): void {
    if (elem.isConnected) {
        moveFunc.call(target, elem, reference);
        return;
    }
    target.insertBefore(elem, reference);
}
