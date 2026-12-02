import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../config';
import { getHistoricalWeatherObservations, normalizeWeatherMeasurement } from './weather-import';

function response(){let status=200,body:any;return {status(code:number){status=code;return this;},json(value:any){body=value;return this;},result(){return {status,body};}};}

test('weather unit conversions retain raw units and normalize only supported variables',()=>{
  assert.deepEqual(normalizeWeatherMeasurement('temperature','68','°F'),{rawValue:68,normalizedValue:20,rawUnit:'°F',normalizedUnit:'°C'});
  assert.equal(normalizeWeatherMeasurement('relative_humidity','0.55','fraction').normalizedValue,55);
  assert.equal(normalizeWeatherMeasurement('precipitation','1','in').normalizedValue,25.4);
  assert.equal(normalizeWeatherMeasurement('wind_speed','36','km/h').normalizedValue,10);
  assert.equal(normalizeWeatherMeasurement('solar_radiation','1','kW/m2').normalizedValue,1000);
  for(const [variable,value,unit] of [['temperature','NaN','°C'],['relative_humidity','101','%'],['precipitation','-1','mm'],['wind_direction','361','deg'],['wind_speed','1','unknown']])assert.throws(()=>normalizeWeatherMeasurement(variable,value,unit));
});

test('historical weather read is scoped to the authenticated organization and validates time filters',async()=>{
  let query:any;const prior=(prisma.weatherObservation as any).findMany;
  (prisma.weatherObservation as any).findMany=async(args:any)=>{query=args;return [{id:'weather-1'}];};
  try{
    const res=response();await getHistoricalWeatherObservations({user:{organizationId:'org-a'},query:{stationId:'station-1',variable:'temperature',from:'2024-01-01T00:00:00Z',limit:'50'}} as any,res as any);
    assert.equal(res.result().status,200);assert.equal(query.where.organizationId,'org-a');assert.equal(query.where.stationId,'station-1');assert.equal(query.where.variable,'temperature');assert.equal(query.where.timestamp.gte.toISOString(),'2024-01-01T00:00:00.000Z');
    const invalid=response();await getHistoricalWeatherObservations({user:{organizationId:'org-a'},query:{from:'not-a-date'}} as any,invalid as any);assert.equal(invalid.result().status,400);
  }finally{(prisma.weatherObservation as any).findMany=prior;}
});
