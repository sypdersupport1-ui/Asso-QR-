/**
 * apps/web/src/tests/sp21-modifier-ui.test.mjs
 *
 * WS-MOD-01 Stage 2 — Frontend SP-21 Modifier UI & Pure Helper Contract Tests
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  calculateCartLinePaise,
  calculateStructuredModifiersPaise,
  serializeModifiersToApiPayload,
  validateModifierGroupSelections,
} from '../lib/customer-money.ts';

const WEB_SRC = path.resolve('apps/web/src');

describe('WS-MOD-01 Stage 2 — Frontend SP-21 Modifier UI & Helpers', () => {
  test('1. Distinct option counting & qty stacking validation (Cheese x2, Paneer x1, Olives x3 = count 3)', () => {
    const groups = [
      {
        id: 'grp-spice',
        name: 'Spice Level',
        description: null,
        selection_mode: 'SINGLE',
        min_selections: 1,
        max_selections: 1,
        is_required: true,
        display_order: 0,
        options: [
          { id: 'opt-mild', name: 'Mild', description: null, price_paise: 0, max_quantity_per_item: 1, display_order: 0 },
        ],
      },
      {
        id: 'grp-top',
        name: 'Toppings',
        description: null,
        selection_mode: 'MULTIPLE',
        min_selections: 0,
        max_selections: 3,
        is_required: false,
        display_order: 1,
        options: [
          { id: 'opt-cheese', name: 'Cheese', description: null, price_paise: 4000, max_quantity_per_item: 5, display_order: 0 },
          { id: 'opt-paneer', name: 'Paneer', description: null, price_paise: 6000, max_quantity_per_item: 3, display_order: 1 },
          { id: 'opt-olives', name: 'Olives', description: null, price_paise: 2000, max_quantity_per_item: 5, display_order: 2 },
          { id: 'opt-jal', name: 'Jalapenos', description: null, price_paise: 2500, max_quantity_per_item: 2, display_order: 3 },
        ],
      },
    ];

    // Missing required group fails
    const missing = validateModifierGroupSelections(groups, {});
    assert.equal(missing.valid, false);
    assert.ok(missing.errors['grp-spice']);

    // Distinct count = 3 (total quantity = 6) passes
    const valid = validateModifierGroupSelections(groups, {
      'grp-spice': { 'opt-mild': 1 },
      'grp-top': { 'opt-cheese': 2, 'opt-paneer': 1, 'opt-olives': 3 },
    });
    assert.equal(valid.valid, true);

    // 4th distinct option exceeds max_selections=3
    const overflow = validateModifierGroupSelections(groups, {
      'grp-spice': { 'opt-mild': 1 },
      'grp-top': { 'opt-cheese': 1, 'opt-paneer': 1, 'opt-olives': 1, 'opt-jal': 1 },
    });
    assert.equal(overflow.valid, false);
    assert.ok(overflow.errors['grp-top']);

    // Option quantity exceeding max_quantity_per_item rejected
    const qtyOver = validateModifierGroupSelections(groups, {
      'grp-spice': { 'opt-mild': 1 },
      'grp-top': { 'opt-jal': 3 },
    });
    assert.equal(qtyOver.valid, false);
    assert.ok(qtyOver.errors['grp-top']);
  });

  test('2. Integer-paise structured modifier pricing & canonical grouped payload serialization', () => {
    const selected = [
      {
        modifier_group_id: 'g-2',
        group_name: 'Toppings',
        group_display_order: 1,
        option_id: 'o-b',
        option_name: 'Cheese',
        price_paise: 4000,
        quantity: 2,
        option_display_order: 0,
      },
      {
        modifier_group_id: 'g-1',
        group_name: 'Spice',
        group_display_order: 0,
        option_id: 'o-a',
        option_name: 'Hot',
        price_paise: 0,
        quantity: 1,
        option_display_order: 0,
      },
    ];

    assert.equal(calculateStructuredModifiersPaise(selected, 2), 16000);
    assert.equal(
      calculateCartLinePaise({
        cartKey: 'k1',
        item_id: 'i1',
        name: 'Pizza',
        base_price_paise: 30000,
        quantity: 2,
        modifiers: [],
        selectedModifiers: selected,
        notes: '',
      }),
      76000,
    );

    const payload = serializeModifiersToApiPayload(selected);
    assert.deepEqual(payload, [
      { modifier_group_id: 'g-1', options: [{ option_id: 'o-a', quantity: 1 }] },
      { modifier_group_id: 'g-2', options: [{ option_id: 'o-b', quantity: 2 }] },
    ]);
  });

  test('3. UI component source contracts: Dynamic Modal, CartDrawer, Admin View, KDS Display', () => {
    const modal = fs.readFileSync(path.join(WEB_SRC, 'components/customer/ItemCustomizationModal.tsx'), 'utf8');
    assert.match(modal, /modifier-groups-container/);
    assert.match(modal, /validateModifierGroupSelections/);
    assert.match(modal, /distinct options/);
    assert.match(modal, /modifier-qty-stepper-/);
    assert.match(modal, /Final total is verified server-side/);

    const cartDrawer = fs.readFileSync(path.join(WEB_SRC, 'components/customer/CartDrawer.tsx'), 'utf8');
    assert.match(cartDrawer, /serializeModifiersToApiPayload/);
    assert.match(cartDrawer, /edit-cart-item-/);

    const adminView = fs.readFileSync(path.join(WEB_SRC, 'components/admin/MenuModifiersAdminView.tsx'), 'utf8');
    assert.match(adminView, /menu-modifiers-admin-view/);
    assert.match(adminView, /deactivateModifierGroup/);
    assert.match(adminView, /replaceMenuItemModifierGroups/);

    const adminLayout = fs.readFileSync(path.join(WEB_SRC, 'app/admin/layout.tsx'), 'utf8');
    assert.match(adminLayout, /\/admin\/menu\/modifiers/);

    const kds = fs.readFileSync(path.join(WEB_SRC, 'components/staff/kds/KdsDisplayView.tsx'), 'utf8');
    assert.match(kds, /kds-item-modifiers-/);
    assert.match(kds, /optionNameSnapshot/);
    assert.match(kds, /selectedQuantity/);
  });
});
