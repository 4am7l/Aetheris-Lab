export type GreenValues = { liters:number|null; cost:number|null; carbon:number|null; material:number|null };
export type GreenLine = GreenValues & { side:string; volumeOnly?:boolean; comparison?:boolean; name:string; waste?:string; rate?:number; disposal?:number;
  source?:string; strength?:string; factor?:number; matched?:boolean; guide?:number };
export type GreenRecord = GreenValues & { disposalCost?:number|null; date:string; action:string|null; partial:boolean };
export type GreenDetail = GreenRecord & { lines:GreenLine[]; approved:boolean; incompatible:boolean };
export function total(rows: GreenValues[]):GreenValues {
  const sum = (key:keyof GreenValues) => {
    const values = rows.flatMap(row=>row[key]===null?[]:[row[key]]);
    return values.length ? Number(values.reduce((a,b)=>a+b,0).toPrecision(14)) : null;
  };
  return {liters:sum("liters"),cost:sum("cost"),carbon:sum("carbon"),material:sum("material")};
}
