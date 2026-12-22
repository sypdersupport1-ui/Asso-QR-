'use client';

/**
 * apps/web/src/components/customer/ItemCustomizationModal.tsx
 *
 * SP-21 Dynamic Relational Modifier Customization Modal / Bottom Sheet.
 * Authority: WS-MOD-01 Design v1.3.2, AGENTS.md §4 (Integer Paise Only)
 *
 * Binding Product Owner rules reflected in UI (authoritative enforcement in Fastify):
 * - Selection limits count DISTINCT selected option IDs, not option quantities.
 * - Required group iff min_selections >= 1.
 * - SINGLE mode uses radio selection; MULTIPLE mode uses checkbox + per-option qty steppers.
 * - Option quantity per menu-item unit bounded by [1, min(20, max_quantity_per_item)].
 * - All displayed totals use integer paise arithmetic (BigInt) and are clearly marked as estimates;
 *   final pricing and validation are always enforced server-side.
 */

import type { PublishedMenuItem, PublishedModifierGroup } from '@asso/api-client';
import { useMemo, useState, type FC } from 'react';

import {
  calculateStructuredModifiersPaise,
  formatPaiseINR,
  validateModifierGroupSelections,
  type CartModifierSelection,
  type SelectedModifierOptionEntry,
} from '../../lib/customer-money';

export interface ItemCustomizationModalProps {
  item: PublishedMenuItem;
  initialQuantity?: number;
  initialNotes?: string;
  initialSelectedModifiers?: SelectedModifierOptionEntry[];
  submitLabel?: string;
  onClose: () => void;
  onAddToCart: (selection: {
    item: PublishedMenuItem;
    quantity: number;
    modifiers: CartModifierSelection[];
    selectedModifiers: SelectedModifierOptionEntry[];
    notes: string;
  }) => void;
}

function buildInitialSelectionsMap(
  initial: SelectedModifierOptionEntry[] | undefined,
): Record<string, Record<string, number>> {
  const map: Record<string, Record<string, number>> = {};
  if (!initial) return map;
  for (const m of initial) {
    const groupMap = map[m.modifier_group_id] ?? {};
    groupMap[m.option_id] = m.quantity;
    map[m.modifier_group_id] = groupMap;
  }
  return map;
}

export const ItemCustomizationModal: FC<ItemCustomizationModalProps> = ({
  item,
  initialQuantity = 1,
  initialNotes = '',
  initialSelectedModifiers,
  submitLabel,
  onClose,
  onAddToCart,
}) => {
  const [quantity, setQuantity] = useState<number>(initialQuantity);
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, Record<string, number>>>(
    () => buildInitialSelectionsMap(initialSelectedModifiers),
  );
  const [legacySelectedIds, setLegacySelectedIds] = useState<string[]>([]);
  const [notes, setNotes] = useState<string>(initialNotes);
  const [showValidation, setShowValidation] = useState<boolean>(false);

  const modifierGroups: PublishedModifierGroup[] = useMemo(
    () => [...(item.modifier_groups ?? [])].sort((a, b) => a.display_order - b.display_order),
    [item.modifier_groups],
  );
  const legacyModifiers = modifierGroups.length === 0 ? (item.modifiers ?? []) : [];

  const structuredSelections: SelectedModifierOptionEntry[] = useMemo(() => {
    const entries: SelectedModifierOptionEntry[] = [];
    for (const group of modifierGroups) {
      const groupMap = selectedByGroup[group.id] ?? {};
      const sortedOpts = [...group.options].sort((a, b) => a.display_order - b.display_order);
      for (const opt of sortedOpts) {
        const qty = groupMap[opt.id] ?? 0;
        if (qty > 0) {
          entries.push({
            modifier_group_id: group.id,
            group_name: group.name,
            group_display_order: group.display_order,
            option_id: opt.id,
            option_name: opt.name,
            price_paise: opt.price_paise,
            quantity: qty,
            option_display_order: opt.display_order,
          });
        }
      }
    }
    return entries;
  }, [modifierGroups, selectedByGroup]);

  const legacySelected: CartModifierSelection[] = useMemo(
    () => legacyModifiers.filter((m) => legacySelectedIds.includes(m.id)),
    [legacyModifiers, legacySelectedIds],
  );

  const validation = useMemo(
    () => validateModifierGroupSelections(modifierGroups, selectedByGroup),
    [modifierGroups, selectedByGroup],
  );

  // Integer paise display totals (server recalculates authoritatively)
  const baseLinePaise = Number(BigInt(item.base_price_paise) * BigInt(quantity));
  const structuredModsPaise = calculateStructuredModifiersPaise(structuredSelections, quantity);
  let legacyModsPaise = 0;
  for (const mod of legacySelected) {
    legacyModsPaise += mod.price_paise * quantity;
  }
  const totalEstimatePaise = baseLinePaise + structuredModsPaise;

  const handleSelectSingle = (groupId: string, optionId: string, isRequired: boolean) => {
    setSelectedByGroup((prev) => {
      const current = prev[groupId] ?? {};
      const alreadySelected = (current[optionId] ?? 0) > 0;
      if (alreadySelected && !isRequired) {
        return { ...prev, [groupId]: {} };
      }
      return { ...prev, [groupId]: { [optionId]: 1 } };
    });
  };

  const handleToggleMultiple = (group: PublishedModifierGroup, optionId: string) => {
    setSelectedByGroup((prev) => {
      const current = { ...(prev[group.id] ?? {}) };
      const existingQty = current[optionId] ?? 0;
      if (existingQty > 0) {
        delete current[optionId];
        return { ...prev, [group.id]: current };
      }
      const distinctCount = Object.values(current).filter((q) => q > 0).length;
      if (distinctCount >= group.max_selections) {
        return prev; // Enforces max distinct option IDs
      }
      current[optionId] = 1;
      return { ...prev, [group.id]: current };
    });
  };

  const handleOptionQtyChange = (
    groupId: string,
    optionId: string,
    nextQty: number,
    maxAllowed: number,
  ) => {
    const ceiling = Math.min(20, maxAllowed);
    setSelectedByGroup((prev) => {
      const current = { ...(prev[groupId] ?? {}) };
      if (nextQty <= 0) {
        delete current[optionId];
      } else {
        current[optionId] = Math.min(ceiling, nextQty);
      }
      return { ...prev, [groupId]: current };
    });
  };

  const handleConfirm = () => {
    if (!item.is_available) return;
    if (modifierGroups.length > 0 && !validation.valid) {
      setShowValidation(true);
      return;
    }
    onAddToCart({
      item,
      quantity,
      modifiers: legacySelected,
      selectedModifiers: structuredSelections,
      notes,
    });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Customize ${item.name}`}
      data-testid="item-customization-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 60,
        padding: '16px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '540px',
          maxHeight: '88vh',
          overflowY: 'auto',
          backgroundColor: '#FFFFFF',
          borderRadius: '22px',
          boxShadow: '0 24px 50px rgba(15, 23, 42, 0.28)',
          padding: '22px 22px 24px',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
              {item.is_veg !== undefined && (
                <span
                  aria-label={item.is_veg ? 'Vegetarian' : 'Non-Vegetarian'}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 8px',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontWeight: 700,
                    backgroundColor: item.is_veg ? '#ECFDF5' : '#FEF2F2',
                    color: item.is_veg ? '#047857' : '#B91C1C',
                    border: `1px solid ${item.is_veg ? '#A7F3D0' : '#FECACA'}`,
                  }}
                >
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      backgroundColor: item.is_veg ? '#059669' : '#DC2626',
                    }}
                  />
                  {item.is_veg ? 'VEG' : 'NON-VEG'}
                </span>
              )}
              {!item.is_available && (
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontWeight: 700,
                    backgroundColor: '#F1F5F9',
                    color: '#475569',
                  }}
                >
                  SOLD OUT
                </span>
              )}
            </div>
            <h2 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 6px 0', color: '#0F172A' }}>
              {item.name}
            </h2>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#EA580C' }}>
              {formatPaiseINR(item.base_price_paise)}
            </div>
          </div>

          <button
            type="button"
            aria-label="Close customization modal"
            onClick={onClose}
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '50%',
              border: '1px solid #E2E8F0',
              backgroundColor: '#F8FAFC',
              color: '#475569',
              fontSize: '18px',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>

        {item.description && (
          <p style={{ fontSize: '14px', color: '#475569', lineHeight: 1.5, margin: '12px 0 18px 0' }}>
            {item.description}
          </p>
        )}

        {/* SP-21 Relational Modifier Groups */}
        {modifierGroups.length > 0 && (
          <div data-testid="modifier-groups-container" style={{ display: 'flex', flexDirection: 'column', gap: '18px', marginBottom: '18px' }}>
            {modifierGroups.map((group) => {
              const groupMap = selectedByGroup[group.id] ?? {};
              const distinctCount = Object.values(groupMap).filter((q) => q > 0).length;
              const groupError = showValidation ? validation.errors[group.id] : undefined;
              const sortedOptions = [...group.options].sort((a, b) => a.display_order - b.display_order);

              return (
                <section
                  key={group.id}
                  data-testid={`modifier-group-${group.id}`}
                  aria-label={group.name}
                  style={{
                    border: `1.5px solid ${groupError ? '#EF4444' : '#E2E8F0'}`,
                    borderRadius: '14px',
                    padding: '12px 14px',
                    backgroundColor: '#FFFFFF',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                    <h3 style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', margin: 0 }}>
                      {group.name}
                    </h3>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: '999px',
                        backgroundColor: group.is_required ? '#FEF2F2' : '#F1F5F9',
                        color: group.is_required ? '#B91C1C' : '#475569',
                      }}
                    >
                      {group.is_required ? 'Required' : 'Optional'}
                    </span>
                  </div>

                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '10px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span>
                      {group.selection_mode === 'SINGLE'
                        ? 'Choose 1 option'
                        : group.min_selections > 0
                          ? `Select ${String(group.min_selections)}–${String(group.max_selections)} distinct options`
                          : `Select up to ${String(group.max_selections)} distinct options`}
                    </span>
                    <span data-testid={`modifier-group-count-${group.id}`} style={{ fontWeight: 600 }}>
                      {String(distinctCount)}/{String(group.max_selections)} selected
                    </span>
                  </div>

                  {group.description && (
                    <p style={{ fontSize: '12px', color: '#64748B', margin: '0 0 8px 0' }}>
                      {group.description}
                    </p>
                  )}

                  {groupError && (
                    <div
                      role="alert"
                      data-testid={`modifier-group-error-${group.id}`}
                      style={{ fontSize: '12px', color: '#B91C1C', fontWeight: 600, marginBottom: '8px' }}
                    >
                      {groupError}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {sortedOptions.map((opt) => {
                      const optQty = groupMap[opt.id] ?? 0;
                      const isSelected = optQty > 0;
                      const maxOptQty = Math.min(20, opt.max_quantity_per_item);
                      const atDistinctMax =
                        group.selection_mode === 'MULTIPLE' &&
                        !isSelected &&
                        distinctCount >= group.max_selections;

                      return (
                        <div
                          key={opt.id}
                          data-testid={`modifier-option-${opt.id}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                            padding: '10px 12px',
                            borderRadius: '10px',
                            border: `1.5px solid ${isSelected ? '#EA580C' : '#E2E8F0'}`,
                            backgroundColor: isSelected ? '#FFF7ED' : atDistinctMax ? '#F8FAFC' : '#FFFFFF',
                            opacity: atDistinctMax ? 0.6 : 1,
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '10px',
                              flex: 1,
                              cursor: atDistinctMax ? 'not-allowed' : 'pointer',
                              fontSize: '14px',
                              fontWeight: 500,
                            }}
                          >
                            <input
                              type={group.selection_mode === 'SINGLE' ? 'radio' : 'checkbox'}
                              name={`mod-group-${group.id}`}
                              checked={isSelected}
                              disabled={atDistinctMax}
                              onChange={() => {
                                if (group.selection_mode === 'SINGLE') {
                                  handleSelectSingle(group.id, opt.id, group.is_required);
                                } else {
                                  handleToggleMultiple(group, opt.id);
                                }
                              }}
                              style={{ accentColor: '#EA580C', width: '16px', height: '16px' }}
                            />
                            <span>
                              <span style={{ display: 'block', color: '#0F172A' }}>{opt.name}</span>
                              {opt.description && (
                                <span style={{ display: 'block', fontSize: '11px', color: '#64748B' }}>
                                  {opt.description}
                                </span>
                              )}
                            </span>
                          </label>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13px', fontWeight: 600, color: '#475569', whiteSpace: 'nowrap' }}>
                              {opt.price_paise > 0 ? `+${formatPaiseINR(opt.price_paise)}` : 'Free'}
                            </span>

                            {isSelected && maxOptQty > 1 && (
                              <div
                                data-testid={`modifier-qty-stepper-${opt.id}`}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  border: '1px solid #FDBA74',
                                  borderRadius: '8px',
                                  backgroundColor: '#FFFFFF',
                                  overflow: 'hidden',
                                }}
                              >
                                <button
                                  type="button"
                                  aria-label={`Decrease ${opt.name} quantity`}
                                  onClick={() => {
                                    handleOptionQtyChange(group.id, opt.id, optQty - 1, maxOptQty);
                                  }}
                                  style={{
                                    width: '26px',
                                    height: '26px',
                                    border: 'none',
                                    backgroundColor: '#FFF7ED',
                                    color: '#C2410C',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  −
                                </button>
                                <span
                                  data-testid={`modifier-qty-value-${opt.id}`}
                                  style={{ minWidth: '22px', textAlign: 'center', fontSize: '12px', fontWeight: 700 }}
                                >
                                  {optQty}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Increase ${opt.name} quantity`}
                                  disabled={optQty >= maxOptQty}
                                  onClick={() => {
                                    handleOptionQtyChange(group.id, opt.id, optQty + 1, maxOptQty);
                                  }}
                                  style={{
                                    width: '26px',
                                    height: '26px',
                                    border: 'none',
                                    backgroundColor: '#FFF7ED',
                                    color: optQty >= maxOptQty ? '#CBD5E1' : '#C2410C',
                                    fontWeight: 700,
                                    cursor: optQty >= maxOptQty ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  +
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {/* Legacy flat mock modifiers fallback (only when item has no SP-21 modifier_groups) */}
        {legacyModifiers.length > 0 && (
          <div style={{ marginBottom: '18px' }}>
            <h3
              style={{
                fontSize: '13px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: '#334155',
                margin: '0 0 10px 0',
              }}
            >
              Options &amp; Add-ons
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {legacyModifiers.map((mod) => {
                const checked = legacySelectedIds.includes(mod.id);
                return (
                  <label
                    key={mod.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: `1.5px solid ${checked ? '#EA580C' : '#E2E8F0'}`,
                      backgroundColor: checked ? '#FFF7ED' : '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '14px', fontWeight: 500 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setLegacySelectedIds((prev) =>
                            prev.includes(mod.id) ? prev.filter((id) => id !== mod.id) : [...prev, mod.id],
                          );
                        }}
                        style={{ accentColor: '#EA580C', width: '16px', height: '16px' }}
                      />
                      {mod.name}
                    </span>
                    <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748B' }}>
                      {mod.price_paise > 0 ? `+${formatPaiseINR(mod.price_paise)}` : 'Included'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Special Instructions */}
        <div style={{ marginBottom: '20px' }}>
          <label
            htmlFor="item-special-instructions"
            style={{
              display: 'block',
              fontSize: '13px',
              fontWeight: 700,
              color: '#334155',
              marginBottom: '6px',
            }}
          >
            Special Kitchen Instructions (optional)
          </label>
          <textarea
            id="item-special-instructions"
            rows={2}
            maxLength={200}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g., Less oil, extra chutney, no onions..."
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid #CBD5E1',
              fontSize: '14px',
              fontFamily: 'inherit',
              resize: 'none',
            }}
          />
        </div>

        {/* Quantity + Confirm Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            borderTop: '1px solid #E2E8F0',
            paddingTop: '16px',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              border: '1.5px solid #CBD5E1',
              borderRadius: '12px',
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              aria-label="Decrease quantity"
              disabled={!item.is_available || quantity <= 1}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              style={{
                width: '38px',
                height: '42px',
                border: 'none',
                backgroundColor: '#F8FAFC',
                fontSize: '18px',
                fontWeight: 700,
                cursor: item.is_available && quantity > 1 ? 'pointer' : 'not-allowed',
                color: '#0F172A',
              }}
            >
              −
            </button>
            <span
              data-testid="modal-quantity-value"
              style={{
                minWidth: '34px',
                textAlign: 'center',
                fontSize: '15px',
                fontWeight: 700,
              }}
            >
              {quantity}
            </span>
            <button
              type="button"
              aria-label="Increase quantity"
              disabled={!item.is_available || quantity >= 99}
              onClick={() => setQuantity((q) => Math.min(99, q + 1))}
              style={{
                width: '38px',
                height: '42px',
                border: 'none',
                backgroundColor: '#F8FAFC',
                fontSize: '18px',
                fontWeight: 700,
                cursor: item.is_available && quantity < 99 ? 'pointer' : 'not-allowed',
                color: '#0F172A',
              }}
            >
              +
            </button>
          </div>

          <button
            type="button"
            data-testid="modal-add-to-cart"
            disabled={!item.is_available}
            onClick={handleConfirm}
            style={{
              flex: 1,
              height: '46px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor:
                item.is_available && (modifierGroups.length === 0 || validation.valid)
                  ? '#EA580C'
                  : item.is_available
                    ? '#94A3B8'
                    : '#CBD5E1',
              color: item.is_available ? '#FFFFFF' : '#64748B',
              fontSize: '15px',
              fontWeight: 700,
              cursor: item.is_available ? 'pointer' : 'not-allowed',
              padding: '0 16px',
            }}
          >
            {item.is_available
              ? `${submitLabel ?? 'Add to Cart'} • ${formatPaiseINR(totalEstimatePaise)}`
              : 'Currently Unavailable'}
          </button>
        </div>

        {(structuredModsPaise > 0 || legacyModsPaise > 0) && (
          <p style={{ fontSize: '11px', color: '#64748B', margin: '8px 0 0 0', textAlign: 'right' }}>
            {structuredModsPaise > 0
              ? `Includes estimated add-ons (+${formatPaiseINR(structuredModsPaise)}). Final total is verified server-side.`
              : `Selected add-on preferences noted for kitchen (+${formatPaiseINR(legacyModsPaise)} est.).`}
          </p>
        )}
      </div>
    </div>
  );
};
