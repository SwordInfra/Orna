// Orna #312: shared wire contract with the other repository.
export const NOTE_LOCALES=['en','zh-CN','zh-TW','ja'];
export const NOTE_GROUPS=['features','improvements','fixes'];
export const NOTE_LIMIT=10;
export const NOTE_MAX_BYTES=32768;
export const validVersion=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}$/.test(v)&&v.split('.').every(n=>Number(n)<=65535);
export function compareVersion(a,b){
 const x=a.split('.').map(Number),y=b.split('.').map(Number);
 for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];
 return 0;
}
export function normalizeLocales(locales){
 if(!locales||typeof locales!=='object'||Object.keys(locales).length!==NOTE_LOCALES.length)return null;
 const result={};
 for(const lang of NOTE_LOCALES){
  const entry=locales[lang];
  if(!entry||typeof entry!=='object'||Object.keys(entry).length!==NOTE_GROUPS.length)return null;
  const groups={};let total=0;
  for(const group of NOTE_GROUPS){
   const lines=entry[group];
   if(!Array.isArray(lines)||lines.length>10||lines.some(s=>typeof s!=='string'||!s.trim()||s.length>400||/[\u0000-\u001f\u007f]/.test(s)))return null;
   groups[group]=lines.map(s=>s.trim());total+=lines.length;
  }
  if(!total||total>15)return null;
  result[lang]=groups;
 }
 return result;
}
export function normalizeNote(note,version){
 if(!note||note.version!==version||!validVersion(version))return null;
 if(note.previousVersion!==null&&(!validVersion(note.previousVersion)||compareVersion(note.previousVersion,version)>=0))return null;
 const date=note.publishedAt;
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)return null;
 const locales=normalizeLocales(note.locales);
 if(!locales)return null;
 const result={version,previousVersion:note.previousVersion,publishedAt:date,locales};
 return new TextEncoder().encode(JSON.stringify(result)).length<=NOTE_MAX_BYTES?result:null;
}

export function normalizeHistory(notes,latest,installed){
 if(!Array.isArray(notes))return [];
 const result=[];let expected=latest;
 for(const raw of notes.slice(0,NOTE_LIMIT)){
  if(!validVersion(expected)||compareVersion(expected,installed)<=0)break;
  const note=normalizeNote(raw,expected);
  if(!note)break;
  result.push(note);expected=note.previousVersion;
 }
 return result;
}
