import { describe, expect, it } from 'vitest';
import { FcdStreamParser, classifyVehicleType, parseFcdXmlString } from '../src/core/xmlStreamParser';
import { parseNetXml } from '../src/core/projection';
import { decodeHeadingDeg, decodeSpeedMps } from '../src/core/sumoviz';

describe('FcdStreamParser & .net.xml projection', () => {
  it('parses identical output under hostile 1-byte chunk splitting fuzzing', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<fcd-export>
  <timestep time="0.00">
    <vehicle speed="12.5" id="veh_α1" y="15.0" x="10.0" angle="45.0" type="passenger"/>
    <vehicle type="city_bus" angle="359.2" x="2.0" y="3.0" id="b1" speed="0.0"/>
    <person id="ped_1" x="1.0" y="2.0" angle="180.0" speed="1.2"/>
  </timestep>
  <timestep time="1.00">
    <vehicle id="veh_α1" x="22.5" y="15.0" angle="45.0" speed="12.5" type="passenger"/>
    <vehicle id="bad_nan" x="NaN" y="3.0" angle="0" speed="5.0"/>
    <vehicle id="trk_9" x="30.0" y="-4.0" angle="90.0" speed="8.0" type="truck"/>
  </timestep>
</fcd-export>`;

    const parser = new FcdStreamParser({ name: '1-byte fuzz' });
    for (let i = 0; i < xml.length; i++) {
      parser.push(xml[i]);
    }
    const bundle = parser.finish();

    expect(bundle.frameCount).toBe(2);
    expect(bundle.vehId.length).toBe(5); // bad_nan skipped cleanly
    expect(parser.skippedRows).toBe(1);
    expect(bundle.vType[0]).toBe(0); // car
    expect(bundle.vType[1]).toBe(1); // bus
    expect(bundle.vType[4]).toBe(2); // truck
    expect(decodeSpeedMps(bundle.speedU16[0])).toBeCloseTo(12.5, 2);
    expect(decodeHeadingDeg(bundle.headingU16[1])).toBeCloseTo(359.2, 1);
  });

  it('blocks XXE <!DOCTYPE> and <!ENTITY> payloads immediately', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><fcd-export></fcd-export>`;
    expect(() => parseFcdXmlString(xxe)).toThrowError(/DOCTYPE|ENTITY/i);
    expect(() => parseNetXml(xxe)).toThrowError(/DOCTYPE|ENTITY/i);
  });

  it('fails fast with OVER_BUDGET_USE_COLAB when record cap is exceeded', () => {
    const xml = `<fcd-export><timestep time="0"><vehicle id="a" x="0" y="0"/><vehicle id="b" x="1" y="1"/><vehicle id="c" x="2" y="2"/></timestep></fcd-export>`;
    const parser = new FcdStreamParser({ maxRecords: 2 });
    expect(() => parser.push(xml)).toThrowError(/budget/i);
  });

  it('handles unclosed tag carry buffer > 1 MiB safely', () => {
    const parser = new FcdStreamParser();
    const garbage = '<vehicle id="' + 'x'.repeat(1024 * 1024 + 16);
    expect(() => parser.push(garbage)).toThrowError(/1 MiB/i);
  });

  it('classifies SUMO vTypes accurately without legacy typo bugs', () => {
    expect(classifyVehicleType('city_bus', 'veh_0')).toBe(1);
    expect(classifyVehicleType('hgv_trailer', 'veh_1')).toBe(2);
    expect(classifyVehicleType('ebike', 'veh_2')).toBe(3);
    expect(classifyVehicleType('passenger', 'veh_3')).toBe(0);
    expect(classifyVehicleType(null, 'aasdasdasdped_1')).toBe(0);
  });

  it('falls back cleanly to local_xy mode when .net.xml has projParameter="!"', () => {
    const net = parseNetXml(`<net>
      <location netOffset="0,0" convBoundary="0,0,200,100" origBoundary="0,0,200,100" projParameter="!"/>
      <edge id="e"><lane id="e_0" shape="0,50 200,50" width="3.2" speed="13.89"/></edge>
    </net>`);
    expect(net.coordMode).toBe('local_xy');
    expect(net.lanes.length).toBe(1);
    // Centered around (100, 50)
    expect(net.lanes[0].pts).toEqual([-100, 0, 100, 0]);
  });
});
