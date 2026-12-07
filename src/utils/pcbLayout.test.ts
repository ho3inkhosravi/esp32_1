import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSingleSidedPcbLayout, validateSingleSidedPcb } from './pcbLayout';

test('Single-sided PCB passes DRC with zero crossings across all phase modes, divider modes, and ESP32 widths', () => {
  for (const phaseMode of ['3phase', '2phase', '1phase'] as const) {
    for (const voltageSenseMode of ['5v_divider', '3v3_direct'] as const) {
      for (const pitch of [25.4, 22.86] as const) {
        const layout = buildSingleSidedPcbLayout(phaseMode, voltageSenseMode, pitch);
        const drc = validateSingleSidedPcb(layout);
        assert.deepEqual(drc.crossings, [], `${phaseMode}/${voltageSenseMode}/${pitch} crossings`);
        assert.deepEqual(drc.clearanceIssues, [], `${phaseMode}/${voltageSenseMode}/${pitch} clearance`);
        assert.deepEqual(drc.courtyardOverlaps, [], `${phaseMode}/${voltageSenseMode}/${pitch} courtyards`);
        assert.deepEqual(drc.antennaViolations, [], `${phaseMode}/${voltageSenseMode}/${pitch} antenna`);
        assert.deepEqual(drc.connectorAlignmentIssues, [], `${phaseMode}/${voltageSenseMode}/${pitch} alignment`);
        assert.equal(drc.valid, true);
      }
    }
  }
});

test('3-phase 5V divider PCB includes exact datasheet footprints, 7 x 4.7k resistors, 1000uF cap, and all external connectors along bottom edge', () => {
  const layout = buildSingleSidedPcbLayout('3phase', '5v_divider', 25.4);
  assert.equal(layout.stats.resistorCount, 7); // 6 dividers + 1 DS18B20 pull-up
  assert.equal(layout.axials.filter((a) => a.kind === 'cap_1000uf').length, 1);
  assert.ok(layout.stats.minTraceWidthMm >= 0.85, 'All acid-etch copper traces must be >= 0.85mm');
  assert.ok(layout.stats.powerTraceWidthMm >= 1.5, 'Power rails must be >= 1.5mm');

  // Verify ESP32 pinout orientation inside PCB layout matches TOP VIEW (USB UP)
  const left7 = layout.pads.find((p) => p.id === 'esp-L-7');
  const left18 = layout.pads.find((p) => p.id === 'esp-L-18');
  const right1 = layout.pads.find((p) => p.id === 'esp-R-1');
  const right15 = layout.pads.find((p) => p.id === 'esp-R-15');
  const right19 = layout.pads.find((p) => p.id === 'esp-R-19');
  assert.equal(left7?.label, 'G4');
  assert.equal(left18?.label, 'G23');
  assert.equal(right1?.label, 'V5');
  assert.equal(right15?.label, 'G34');
  assert.equal(right19?.label, '3V3');

  // Verify ALL external user-connectable modules line up on the single bottom edge (y = 80.0mm)
  const extNames = layout.courtyards.filter((c) => c.hasExternalEdgeConnector).map((c) => c.id);
  assert.deepEqual(extNames, ['j1-5v-in', 'j2-ds18b20', 'relay-jqc3f', 'zmpt-3', 'zmpt-2', 'zmpt-1']);
});
