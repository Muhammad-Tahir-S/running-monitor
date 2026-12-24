// The parser reads the profile and keeps category records with their value.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { WATCH } from './synth';

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_GB">
<ExportDate value="2026-03-01 08:00:00 +0100"/>
<Me HKCharacteristicTypeIdentifierDateOfBirth="1990-05-17" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexFemale" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeNotSet"/>
<Record type="HKCategoryTypeIdentifierMenstrualFlow" ${WATCH} startDate="2026-02-01 07:00:00 +0100" endDate="2026-02-01 07:00:00 +0100" value="HKCategoryValueMenstrualFlowMedium"/>
<Record type="HKCategoryTypeIdentifierMenstrualFlow" ${WATCH} startDate="2026-02-02 07:00:00 +0100" endDate="2026-02-02 07:00:00 +0100" value="HKCategoryValueMenstrualFlowUnspecified"/>
<Record type="HKQuantityTypeIdentifierHeartRate" ${WATCH} unit="count/min" startDate="2026-02-02 08:00:00 +0100" endDate="2026-02-02 08:00:00 +0100" value="61"/>
<Record type="HKQuantityTypeIdentifierCyclingPower" ${WATCH} unit="W" startDate="2026-02-02 08:00:00 +0100" endDate="2026-02-02 08:00:01 +0100" value="180"/>
</HealthData>`;

async function parse(s: string) {
  const bytes = new TextEncoder().encode(s);
  async function* chunks() {
    yield bytes;
  }
  return parseExport(chunks(), { totalBytes: bytes.length, isZip: false });
}

describe('export parser', () => {
  it('reads date of birth and sex from <Me>', async () => {
    const raw = await parse(xml);
    expect(raw.me).toEqual({ dob: '1990-05-17', sex: 'female' });
  });
  it('keeps menstrual-flow records with their category', async () => {
    const raw = await parse(xml);
    expect(raw.records.MenstrualFlow.cat).toEqual(['Medium', 'Unspecified']);
    expect(raw.records.CyclingPower.v).toEqual([180]);
  });
  it('reads the watch hardware even though it contains a comma', async () => {
    const raw = await parse(xml);
    expect(raw.audit.devicesByMonth['2026-02']).toEqual({ 'Watch7,1 11.0': 1 });
  });
  it('leaves the profile empty when <Me> is missing or blank', async () => {
    const raw = await parse(xml.replace(/<Me [^>]*\/>/, '<Me HKCharacteristicTypeIdentifierDateOfBirth="" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>'));
    expect(raw.me).toEqual({ dob: null, sex: null });
  });
});
