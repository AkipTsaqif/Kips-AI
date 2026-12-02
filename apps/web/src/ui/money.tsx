import { formatCredits, formatIdr } from '../format.js';
export function Money({idr}: {idr: number}) { return <span data-slot="money">{formatIdr(idr)}</span>; }
export function Credits({value}: {value: string}) { return <span data-slot="credits">{formatCredits(value)}</span>; }
