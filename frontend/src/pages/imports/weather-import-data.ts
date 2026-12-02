export type WeatherVariable = 'temperature' | 'relative_humidity' | 'precipitation' | 'wind_speed' | 'wind_direction' | 'solar_radiation';
export type WeatherMeasurement = { variable: WeatherVariable; column: string; rawUnit: string; normalizedUnit: string; stationId?: string; stationLabel?: string };
export type WeatherFileDraft = { file: File; headers: string[]; rows: string[][]; timestampColumn: string; timestampFormat: string; timezone: string; stationId: string; sourceLicense: string; sourceUrl: string; measurements: WeatherMeasurement[]; confidence: 'HIGH'|'MEDIUM'|'REVIEW'; evidence: string[] };
const norm=(value:string)=>value.trim().toLowerCase().replace(/[\s-]+/g,'_');
const aliases:Record<WeatherVariable,string[]>={temperature:['temperature','air_temperature','air_temperature_c','airtemperature','temp','temp_c','temperature_c'],relative_humidity:['relative_humidity','relative_humidity_%','relative_humidity_pct','humidity','rh'],precipitation:['precipitation','rainfall','rain','precip_mm'],wind_speed:['wind_speed','windspeed'],wind_direction:['wind_direction','wind_dir'],solar_radiation:['solar_radiation','solarradiation','ghi','irradiance']};
export const weatherUnits:Record<WeatherVariable,string[]>={temperature:['°C','°F','K'],relative_humidity:['%','fraction'],precipitation:['mm','cm','in'],wind_speed:['m/s','km/h','mph'],wind_direction:['deg'],solar_radiation:['W/m2','kW/m2']};
const normalizedUnits:Record<string,string>={'°C':'°C','°F':'°C','K':'°C','%':'%','fraction':'%','mm':'mm','cm':'mm','in':'mm','m/s':'m/s','km/h':'m/s','mph':'m/s','deg':'degree','W/m2':'W/m²','kW/m2':'W/m²'};
function detectedUnit(header:string,variable:WeatherVariable){const h=header.toLowerCase();if(variable==='temperature'){if(/fahrenheit|\[\s*°?f\s*\]|_f\b/.test(h))return '°F';if(/kelvin|\[\s*k\s*\]|_k\b/.test(h))return 'K';if(/celsius|\[\s*°?c\s*\]|_c\b/.test(h))return '°C';}if(variable==='relative_humidity'){if(/fraction|ratio/.test(h))return 'fraction';if(/%|percent/.test(h))return '%';}if(variable==='precipitation'){if(/\bin\b|inch/.test(h))return 'in';if(/\bcm\b/.test(h))return 'cm';if(/\bmm\b/.test(h))return 'mm';}if(variable==='wind_speed'){for(const u of ['m/s','km/h','mph'])if(h.includes(u))return u;}if(variable==='wind_direction'&&/(deg|degree)/.test(h))return 'deg';if(variable==='solar_radiation'){if(/kw\s*\/?m/.test(h))return 'kW/m2';if(/w\s*\/?m/.test(h))return 'W/m2';}return '';}
export function inspectWeatherCsv(file:File,parsed:{headers:string[];rows:string[][]},overrides?:Record<string,string>):WeatherFileDraft{
 const byNorm=new Map(parsed.headers.map(header=>[norm(header),header]));const evidence:string[]=[];
 const dateSamples=(column:string)=>{const index=parsed.headers.indexOf(column);return parsed.rows.slice(0,10).map(row=>String(row[index]||'').trim());};
 const isDateSample=(value:string)=>/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:$|[ T])/.test(value)&&Number.isFinite(Date.parse(value));
 const orderedDateColumn=(column:string)=>{const values=dateSamples(column);if(values.length<2||values.some(value=>!value||!isDateSample(value)))return false;const times=values.map(value=>Date.parse(value));return times.every((time,index)=>index===0||time>times[index-1]);};
 const standardTimestamp=overrides?.timestamp||['timestamp','datetime','date_time','date','time'].map(key=>byNorm.get(key)).find(Boolean)||'';
 const unnamedFirst=parsed.headers[0]&&/^unnamed(?::\s*\d+)?$/i.test(parsed.headers[0])&&orderedDateColumn(parsed.headers[0])?parsed.headers[0]:'';
 const timestampColumn=standardTimestamp||unnamedFirst;
 if(standardTimestamp)evidence.push(`Timestamp header “${standardTimestamp}” matched a known timestamp name.`);
 else if(unnamedFirst)evidence.push(`First column “${unnamedFirst}” contains date-like samples in strictly increasing order.`);
 let timestampFormat='';const samples=timestampColumn?dateSamples(timestampColumn).filter(Boolean):[];
 if(samples.length&&samples.every(value=>/^\d{13}(?:\.0+)?$/.test(value)))timestampFormat='UNIX_MILLISECONDS';else if(samples.length&&samples.every(value=>/^\d{10}(?:\.0+)?$/.test(value)))timestampFormat='UNIX_SECONDS';else if(samples.length&&samples.every(value=>/Z$|[+-]\d{2}:?\d{2}$/.test(value))&&samples.every(value=>Number.isFinite(Date.parse(value))))timestampFormat='OFFSET_DATETIME';else if(samples.length&&samples.every(isDateSample))timestampFormat='LOCAL_DATETIME';
 const measurements:WeatherMeasurement[]=[];
 for(const header of parsed.headers){
  const normalized=norm(header);const prefixed=/^(iiitd|airport)_(.+)$/.exec(normalized);const stationId=prefixed?.[1]==='iiitd'?'IIITD':prefixed?.[1]==='airport'?'Airport':'';const stationLabel=stationId==='IIITD'?'IIIT Delhi':stationId==='Airport'?'Airport':'';const variableHeader=prefixed?.[2]||normalized;
  const variable=Object.entries(aliases).find(([,options])=>options.map(norm).includes(variableHeader))?.[0] as WeatherVariable|undefined;if(!variable)continue;
  const key=stationId?`${stationId}.${variable}`:variable;const source=stationId?(overrides?.[key]||header):(overrides?.[variable]||header);if(source!==header)continue;
  const rawUnit=detectedUnit(header,variable);measurements.push({variable,column:header,rawUnit,normalizedUnit:normalizedUnits[rawUnit]||'',...(stationId?{stationId,stationLabel}:{})});
  if(stationId)evidence.push(`“${header}” has the “${stationId}_” station prefix and maps to ${variable.replace(/_/g,' ')}.`);
 }
 const confidence:WeatherFileDraft['confidence']=timestampColumn&&timestampFormat&&measurements.length?'HIGH':timestampColumn||measurements.length?'MEDIUM':'REVIEW';
 const timezone=overrides?.timezone||(timestampFormat==='UNIX_SECONDS'||timestampFormat==='UNIX_MILLISECONDS'||timestampFormat==='OFFSET_DATETIME'?'UTC':'');
 if(timestampFormat==='LOCAL_DATETIME'&&!timezone)evidence.push('Local date/time detected, but no verified timezone metadata was available; timezone confirmation is required.');
 if(measurements.some(item=>!item.rawUnit))evidence.push('One or more source columns do not declare units; confirm units before staging.');
 return {file,headers:parsed.headers,rows:parsed.rows,timestampColumn,timestampFormat,timezone,stationId:overrides?.stationId||'',sourceLicense:'',sourceUrl:'',measurements,confidence,evidence};
}
export function weatherDraftReady(draft:WeatherFileDraft){return Boolean(draft.headers.length&&draft.rows.length&&draft.timestampColumn&&draft.timestampFormat&&draft.timezone&&draft.measurements.length&&draft.measurements.every(item=>item.column&&item.rawUnit&&item.normalizedUnit));}
export function weatherMappedPreview(draft:WeatherFileDraft){return draft.rows.slice(0,5).map((row,index)=>({rowNumber:index+2,timestamp:row[draft.headers.indexOf(draft.timestampColumn)]||'',measurements:draft.measurements.map(item=>({station:item.stationLabel||draft.stationId||'Campus',stationId:item.stationId||draft.stationId||'',variable:item.variable,sourceValue:row[draft.headers.indexOf(item.column)]||null,sourceUnit:item.rawUnit||'Unit confirmation required',normalizedUnit:item.normalizedUnit||'Pending unit confirmation'}))}));}
