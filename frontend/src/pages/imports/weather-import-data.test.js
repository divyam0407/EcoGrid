import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvPreview } from './operational-csv.ts';
import { inspectWeatherCsv, weatherDraftReady, weatherMappedPreview } from './weather-import-data.ts';

test('generic weather CSV inspection detects headers and mapped preview without asserting I-BLEND compatibility',()=>{
  const draft=inspectWeatherCsv({name:'weather.csv'},parseCsvPreview('timestamp,air_temperature_c,relative_humidity_%\n2024-01-01T00:00:00Z,20.5,55'));
  assert.equal(draft.timestampColumn,'timestamp');assert.equal(draft.timestampFormat,'OFFSET_DATETIME');assert.equal(draft.timezone,'UTC');
  assert.equal(draft.measurements.length,2);assert.equal(draft.measurements[0].rawUnit,'°C');assert.equal(weatherDraftReady(draft),true);
  assert.deepEqual(weatherMappedPreview(draft)[0].measurements.map(item=>item.sourceValue),['20.5','55']);
});

test('unknown units and ambiguous local timezone require user review',()=>{
  const draft=inspectWeatherCsv({name:'unknown.csv'},parseCsvPreview('date,temp,wind_speed\n2024-01-01 10:00:00,20,3'));
  assert.equal(draft.timestampFormat,'LOCAL_DATETIME');assert.equal(draft.timezone,'');assert.equal(draft.measurements[0].rawUnit,'');assert.equal(weatherDraftReady(draft),false);
});

test('IIITD and Airport source headers map to separate stations and an ordered unnamed date column',()=>{
  const rows=Array.from({length:5},(_,index)=>`2017-01-0${index+1} 10:00:00,${20+index},${50+index},${25+index},${index===1?'':60+index}`).join('\n');
  const draft=inspectWeatherCsv({name:'IIITD_and_airport_data.csv'},parseCsvPreview(`Unnamed: 0,IIITD_temperature,IIITD_Humidity,Airport_temperature,Airport_Humidity\n${rows}`));
  assert.equal(draft.timestampColumn,'Unnamed: 0');assert.equal(draft.timestampFormat,'LOCAL_DATETIME');assert.equal(draft.timezone,'');assert.equal(draft.confidence,'HIGH');
  assert.deepEqual(draft.measurements.map(item=>[item.stationId,item.stationLabel,item.variable,item.column]),[
    ['IIITD','IIIT Delhi','temperature','IIITD_temperature'],['IIITD','IIIT Delhi','relative_humidity','IIITD_Humidity'],
    ['Airport','Airport','temperature','Airport_temperature'],['Airport','Airport','relative_humidity','Airport_Humidity'],
  ]);
  assert.ok(draft.measurements.every(item=>item.rawUnit===''&&item.normalizedUnit===''));
  assert.ok(draft.evidence.some(item=>item.includes('strictly increasing')));assert.equal(weatherMappedPreview(draft)[0].measurements.length,4);assert.equal(weatherMappedPreview(draft)[1].measurements.find(item=>item.stationId==='Airport'&&item.variable==='relative_humidity').sourceValue,null);
  assert.equal(weatherDraftReady(draft),false,'local timezone and units without metadata must be confirmed');
});

test('unnamed first column is not auto-mapped when samples are invalid or out of order',()=>{
  const invalid=inspectWeatherCsv({name:'invalid.csv'},parseCsvPreview('Unnamed: 0,IIITD_temperature\nnot-a-date,20\ninvalid,21'));
  assert.equal(invalid.timestampColumn,'');assert.equal(invalid.confidence,'MEDIUM');
  const unordered=inspectWeatherCsv({name:'unordered.csv'},parseCsvPreview('Unnamed: 0,IIITD_temperature\n2024-01-02 00:00:00,20\n2024-01-01 00:00:00,21'));
  assert.equal(unordered.timestampColumn,'');
});
