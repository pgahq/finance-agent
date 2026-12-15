import {
  configuredShipToStandIn,
  formatShipToStandInNotes,
  parseShipToStandInConfig,
  pickLearnedShipToStandIn,
  shipToChangeOrderMessage,
  shipToStandInLabel,
  type ShipToStandInDetails,
} from '../lib/ship_to_stand_in.js';

describe('parseShipToStandInConfig', () => {
  it('reads company=Address_ID pairs and a JSON map, case-insensitively', () => {
    expect([...parseShipToStandInConfig('Co-A = ADDR-1 ; co-b=ADDR-2;;bad;=x;y=').entries()]).toEqual([['co-a', 'ADDR-1'], ['co-b', 'ADDR-2']]);
    expect(parseShipToStandInConfig('{"CO-A":"ADDR-1","co-b":7}').get('co-a')).toBe('ADDR-1');
    expect(parseShipToStandInConfig('{"co-b":7}').size).toBe(0);
  });

  it('treats empty and malformed config as no entries', () => {
    expect(parseShipToStandInConfig(undefined).size).toBe(0);
    expect(parseShipToStandInConfig('  ').size).toBe(0);
    expect(parseShipToStandInConfig('{not json').size).toBe(0);
    expect(parseShipToStandInConfig('[1,2]').size).toBe(0);
  });
});

describe('configuredShipToStandIn', () => {
  it('matches any of the company keys and skips a rejected address', () => {
    expect(configuredShipToStandIn('co-a=ADDR-1', [undefined, 'CO-A'], [])).toBe('ADDR-1');
    expect(configuredShipToStandIn('co-a=ADDR-1', ['co-b'], [])).toBeUndefined();
    expect(configuredShipToStandIn('co-a=ADDR-1', ['co-a'], ['addr-1'])).toBeUndefined();
    expect(configuredShipToStandIn(undefined, ['co-a'], [])).toBeUndefined();
  });
});

describe('pickLearnedShipToStandIn', () => {
  const usual = (n: number) => Array.from({ length: n }, () => ['ADDR-USUAL']);

  it('picks the address most recent invoices share', () => {
    expect(pickLearnedShipToStandIn([...usual(4), ['ADDR-OTHER']], [])).toEqual({ addressId: 'ADDR-USUAL', invoiceCount: 4, sampleSize: 5 });
  });

  it('counts an address once per invoice', () => {
    expect(pickLearnedShipToStandIn([['ADDR-A', 'ADDR-A', 'ADDR-A'], ['ADDR-B'], ['ADDR-B']], [])).toBeUndefined();
  });

  it('needs enough invoices, a clear majority, and no tie', () => {
    expect(pickLearnedShipToStandIn(usual(2), [])).toBeUndefined();
    expect(pickLearnedShipToStandIn([...usual(3), ['X'], ['Y'], ['Z']], [])).toBeUndefined();
    expect(pickLearnedShipToStandIn([...usual(3), ...Array.from({ length: 3 }, () => ['ADDR-B'])], [])).toBeUndefined();
    expect(pickLearnedShipToStandIn([], [])).toBeUndefined();
    expect(pickLearnedShipToStandIn([[], []], [])).toBeUndefined();
  });

  it('never picks a rejected address, and a rejected majority leaves no stand-in', () => {
    expect(pickLearnedShipToStandIn(usual(5), ['ADDR-USUAL'])).toBeUndefined();
    expect(pickLearnedShipToStandIn([...Array.from({ length: 4 }, () => ['ADDR-REJECTED']), ...usual(3)], ['ADDR-REJECTED'])).toBeUndefined();
  });
});

describe('stand-in wording', () => {
  const details: ShipToStandInDetails = { addressId: 'ADDR-STANDARD', source: 'workday', rejectedAddressIds: ['ADDR-PO'], lineCount: 1 };

  it('labels the stand-in with both addresses', () => {
    expect(shipToStandInLabel(details)).toBe('temporary stand-in ship-to address ADDR-STANDARD (Workday rejected the PO line ship-to ADDR-PO)');
  });

  it('writes one note paragraph per stand-in fallback and none otherwise', () => {
    const notes = formatShipToStandInNotes([{ field: 'shipToAddress', shipToStandIn: details }, { field: 'currency' }], 'PO-000001');
    expect(notes).toContain("\n\nShip-to stand-in: Workday rejected PO-000001's ship-to address (ADDR-PO)");
    expect(notes).toContain('1 PO-linked invoice line still reference');
    expect(notes).toContain("the ship-to address this company's recent invoices use");
    expect(formatShipToStandInNotes([{ field: 'shipToAddress' }])).toBe('');
    expect(formatShipToStandInNotes([{ field: 'shipToAddress', shipToStandIn: { ...details, source: 'config', rejectedAddressIds: [] } }]))
      .toContain("the purchase order's ship-to address (unknown)");
  });

  it('asks for a change order and keeps what Workday said', () => {
    const rejectedToo = shipToChangeOrderMessage({ rejectedAddressIds: ['ADDR-PO'], standIn: 'ADDR-STANDARD', originalMessage: 'Invalid Ship To' });
    expect(rejectedToo).toContain('and the stand-in ship-to address ADDR-STANDARD as well');
    expect(rejectedToo).toContain('Workday said: Invalid Ship To');
    expect(shipToChangeOrderMessage({ rejectedAddressIds: [], originalMessage: 'x' })).toContain('no stand-in ship-to address could be found for this company');
  });
});
