import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectIBlendOccupancyColumns, identifyIBlendOccupancyBuilding, parseOccupancyCount } from './occupancy-import';

test('I-BLEND building evidence maps supported filename codes and names, leaving unknown or ambiguous inputs for review',()=>{
  assert.equal(identifyIBlendOccupancyBuilding('academic_building_occupancy.csv',[],[]).buildingCode,'ACB');
  assert.equal(identifyIBlendOccupancyBuilding('boys_hostel_wifi.csv',[],[]).buildingCode,'BH');
  assert.equal(identifyIBlendOccupancyBuilding('campus.csv',['building_code'],[{building_code:'SRB'}]).buildingCode,'SRB');
  const unknown=identifyIBlendOccupancyBuilding('occupancy.csv',['timestamp','occupancy_count'],[]);
  assert.equal(unknown.buildingCode,undefined);assert.equal(unknown.confidence,'REVIEW');
  const ambiguous=identifyIBlendOccupancyBuilding('ACB_LB_occupancy.csv',[],[]);
  assert.deepEqual(ambiguous.candidates.sort(),['ACB','LB']);assert.equal(ambiguous.buildingCode,undefined);
  for(const code of ['ACB','BH','DB','GH','LB','LCB','SRB'])assert.equal(identifyIBlendOccupancyBuilding(`${code}.csv`,[],[]).buildingCode,code);
});

test('occupancy headers match the existing importer aliases and detect local I-BLEND timestamps',()=>{
  const columns=detectIBlendOccupancyColumns(['timestamp','occupancy_count'],[{timestamp:'2016-05-01 09:00:00',occupancy_count:'245'}]);
  assert.equal(columns.timestampColumn,'timestamp');assert.equal(columns.valueColumn,'occupancy_count');
  assert.equal(columns.timezone,'Asia/Kolkata');assert.equal(columns.timestampFormat,'LOCAL_DATETIME');assert.equal(columns.confidence,'HIGH');
  const aliases=detectIBlendOccupancyColumns(['time','wifi_count'],[{time:'2016-05-01T03:30:00Z',wifi_count:'0'}]);
  assert.equal(aliases.timestampFormat,'OFFSET_DATETIME');assert.equal(aliases.valueColumn,'wifi_count');
  const iblend=detectIBlendOccupancyColumns(['timestamp','occupancy_count'],[{timestamp:'1392495600.0',occupancy_count:'1.0'},{timestamp:'1392496200',occupancy_count:'2.0'}]);
  assert.equal(iblend.timestampFormat,'UNIX_SECONDS');assert.equal(iblend.timezone,'UTC');assert.equal(iblend.confidence,'HIGH');assert.deepEqual(iblend.warnings,[]);
  assert.equal(detectIBlendOccupancyColumns(['timestamp','occupancy_count'],[{timestamp:'1392495600.5',occupancy_count:'1'}]).timestampFormat,undefined);
});

test('occupancy counts accept integer-form decimal strings and reject missing, fractional, negative and non-finite values',()=>{
  assert.equal(parseOccupancyCount('0'),0);assert.equal(parseOccupancyCount('245'),245);assert.equal(parseOccupancyCount('1.0'),1);assert.equal(parseOccupancyCount('2.000'),2);
  for(const raw of ['', '-1', '-0', '1.5', 'NaN', 'Infinity', '-Infinity', '2147483648'])assert.throws(()=>parseOccupancyCount(raw),/whole number/);
  const detection=detectIBlendOccupancyColumns(['timestamp','occupancy_count'],[{timestamp:'1392495600.0',occupancy_count:'1.5'},{timestamp:'1392496200.0',occupancy_count:'-2'}]);
  assert.ok(detection.warnings.some(warning=>warning.includes('non-integer or negative')));
});
