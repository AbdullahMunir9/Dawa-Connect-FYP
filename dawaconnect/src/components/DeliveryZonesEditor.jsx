import React, { useMemo } from 'react';
import { PlusCircle, Trash2, Truck } from 'lucide-react';
import { MAX_DELIVERY_ZONES, deliveryZonesFromValue, validateDeliveryZones } from '../utils/deliveryPricing.mjs';

export default function DeliveryZonesEditor({ value, onChange, compact = false }) {
  const zones = deliveryZonesFromValue(value);
  const validation = useMemo(() => validateDeliveryZones(zones), [zones]);

  const update = (index, field, rawValue) => {
    const next = zones.map((zone, zoneIndex) => zoneIndex === index
      ? { ...zone, [field]: rawValue === '' ? 0 : Number(rawValue) }
      : zone);
    onChange(next);
  };

  const addZone = () => {
    if (zones.length >= MAX_DELIVERY_ZONES) return;
    const previous = zones[zones.length - 1] || { upToKm: 0, deliveryFee: 0 };
    onChange([...zones, {
      upToKm: Math.min(100, Number(previous.upToKm) + 5),
      deliveryFee: Number(previous.deliveryFee) + 50,
    }]);
  };

  const removeZone = (index) => {
    if (zones.length === 1) return;
    onChange(zones.filter((_, zoneIndex) => zoneIndex !== index));
  };

  return (
    <div style={{ border: '1px solid #dbe4ee', borderRadius: 14, padding: compact ? 14 : 18, background: '#f8fafc' }}>
      <div className="delivery-zones-header" style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'flex-start', marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 10 }}>
          <Truck size={20} color="#0d9488" style={{ marginTop: 2 }} />
          <div>
            <strong style={{ display: 'block', color: '#0f172a', fontSize: 14 }}>Delivery price zones</strong>
            <span style={{ display: 'block', color: '#64748b', fontSize: 12, lineHeight: 1.5, marginTop: 3 }}>
              Add cumulative distance limits. The customer pays the fee of the first zone that contains their address.
            </span>
          </div>
        </div>
        <button type="button" className="btn btn-secondary" onClick={addZone} disabled={zones.length >= MAX_DELIVERY_ZONES} style={{ flex: '0 0 auto' }}>
          <PlusCircle size={16} /> Add zone
        </button>
      </div>

      <div style={{ display: 'grid', gap: 10 }}>
        {zones.map((zone, index) => {
          const lowerBound = index === 0 ? 0 : zones[index - 1].upToKm;
          return (
            <div key={index} className="delivery-zone-row" style={{ display: 'grid', gridTemplateColumns: 'minmax(90px,.7fr) minmax(130px,1fr) minmax(150px,1fr) 38px', gap: 10, alignItems: 'end', padding: 12, border: '1px solid #e2e8f0', borderRadius: 11, background: '#fff' }}>
              <div style={{ alignSelf: 'center' }}>
                <strong style={{ display: 'block', color: '#0f172a', fontSize: 13 }}>Zone {index + 1}</strong>
                <small style={{ color: '#64748b' }}>{lowerBound} km onward</small>
              </div>
              <div className="form-group" style={{ margin: 0 }}>
                <label className="form-label">Up to (km)</label>
                <input className="form-control" type="number" min="0.1" max="100" step="0.1" value={zone.upToKm || ''} onChange={(event) => update(index, 'upToKm', event.target.value)} />
              </div>
              <div className="form-group" style={{ margin: 0 }}>
                <label className="form-label">Delivery fee (PKR)</label>
                <input className="form-control" type="number" min="0" step="1" value={zone.deliveryFee ?? ''} onChange={(event) => update(index, 'deliveryFee', event.target.value)} />
              </div>
              <button type="button" onClick={() => removeZone(index)} disabled={zones.length === 1} aria-label={`Remove delivery zone ${index + 1}`} style={{ height: 42, border: '1px solid #fecaca', borderRadius: 9, background: zones.length === 1 ? '#f8fafc' : '#fff1f2', color: zones.length === 1 ? '#cbd5e1' : '#e11d48', cursor: zones.length === 1 ? 'not-allowed' : 'pointer', display: 'grid', placeItems: 'center' }}>
                <Trash2 size={16} />
              </button>
            </div>
          );
        })}
      </div>
      {!validation.ok && <div className="alert alert-danger" style={{ marginTop: 12, marginBottom: 0 }}>{validation.error}</div>}
      <small style={{ display: 'block', marginTop: 10, color: '#64748b' }}>Maximum {MAX_DELIVERY_ZONES} zones. Radius and fee must increase from one zone to the next.</small>
    </div>
  );
}
