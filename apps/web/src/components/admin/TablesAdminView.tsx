'use client';

/**
 * apps/web/src/components/admin/TablesAdminView.tsx
 *
 * Dining Tables & Service Contexts Administrative View (ADM-003 & KG-03).
 * Provides responsive table list, type & status filters, search, multi-selection (capped at 50),
 * loading skeletons, QR preview, single printing, bulk sheet navigation, and manager-controlled Revoke & Rotate.
 */

import type { ApiClient, ServiceContextItem, RotateQrTokenResponse } from '@asso/api-client';
import Link from 'next/link';
import React, { useState, useEffect, useCallback, useMemo } from 'react';

import { QrPreviewModal } from './QrPreviewModal';
import { QrRotateDialog } from './QrRotateDialog';
import { TableModal } from './TableModal';

export interface TablesAdminViewProps {
  apiClient: ApiClient;
  staffSessionToken: string;
  userRole?: string;
  currentOutletId?: string;
}

export const TablesAdminView: React.FC<TablesAdminViewProps> = ({
  apiClient,
  staffSessionToken,
  userRole = 'RestaurantManager',
  currentOutletId,
}) => {
  const [outlets, setOutlets] = useState<{ id: string; name: string }[]>([]);
  const [selectedOutletId, setSelectedOutletId] = useState<string>(currentOutletId ?? '');
  const [contexts, setContexts] = useState<ServiceContextItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'All' | 'DineIn' | 'Counter' | 'Takeaway'>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Active' | 'Inactive'>('All');

  // Multi-selection for bulk printing
  const [selectedContextIds, setSelectedContextIds] = useState<Set<string>>(new Set());

  // Modal States
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [editingContext, setEditingContext] = useState<ServiceContextItem | null>(null);

  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [previewContext, setPreviewContext] = useState<ServiceContextItem | null>(null);

  const [isRotateDialogOpen, setIsRotateDialogOpen] = useState(false);
  const [rotatingContext, setRotatingContext] = useState<ServiceContextItem | null>(null);

  const isCashier = userRole === 'Cashier';

  // Synchronize when currentOutletId prop changes (e.g. from AdminLayout header selector)
  useEffect(() => {
    if (currentOutletId && currentOutletId !== selectedOutletId) {
      setSelectedOutletId(currentOutletId);
      setSelectedContextIds(new Set());
    }
  }, [currentOutletId, selectedOutletId]);

  // Load Outlets on Mount
  useEffect(() => {
    let isMounted = true;
    apiClient
      .listOutlets(staffSessionToken)
      .then((res: unknown) => {
        if (!isMounted) return;
        const list: { id: string; name: string }[] = Array.isArray(res)
          ? (res as { id: string; name: string }[])
          : ((res as { outlets?: { id: string; name: string }[] }).outlets ?? []);
        setOutlets(list);
        setErrorMessage(null);
        if (list.length > 0) {
          setSelectedOutletId((prev) => {
            if (prev && list.some((o) => o.id === prev)) {
              return prev;
            }
            if (currentOutletId && list.some((o) => o.id === currentOutletId)) {
              return currentOutletId;
            }
            const first = list[0];
            return first ? first.id : prev;
          });
        }
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch outlets');
      });
    return () => {
      isMounted = false;
    };
  }, [apiClient, staffSessionToken, currentOutletId]);

  // Load Contexts
  const fetchContexts = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const opts: { outletId?: string; includeTokens?: boolean } = {
        includeTokens: false, // Ordinary list omits raw tokens for security (ADM-003 & KG-03)
      };
      if (selectedOutletId) {
        opts.outletId = selectedOutletId;
      }
      const list = await apiClient.listServiceContexts(opts, staffSessionToken);
      setContexts(
        Array.isArray(list)
          ? list
          : ((list as { service_contexts?: ServiceContextItem[] }).service_contexts ?? []),
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load service contexts');
    } finally {
      setLoading(false);
    }
  }, [apiClient, selectedOutletId, staffSessionToken]);

  useEffect(() => {
    void fetchContexts();
  }, [fetchContexts]);

  // Filtered contexts
  const filteredContexts = useMemo(() => {
    return contexts.filter((c) => {
      const labelMatch = c.label.toLowerCase().includes(searchQuery.toLowerCase().trim());
      const typeMatch = typeFilter === 'All' || c.context_type === typeFilter;
      const statusMatch =
        statusFilter === 'All' ||
        (statusFilter === 'Active' && c.is_active) ||
        (statusFilter === 'Inactive' && !c.is_active);
      return labelMatch && typeMatch && statusMatch;
    });
  }, [contexts, searchQuery, typeFilter, statusFilter]);

  // Active contexts within current filtered list
  const activeFilteredContexts = useMemo(() => {
    return filteredContexts.filter((c) => c.is_active);
  }, [filteredContexts]);

  // Selection handlers
  const handleToggleSelect = (id: string) => {
    setSelectedContextIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleSelectAllActive = () => {
    const activeIds = activeFilteredContexts.map((c) => c.id);
    const allSelected = activeIds.every((id) => selectedContextIds.has(id));
    setSelectedContextIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        // Deselect all active in view
        activeIds.forEach((id) => next.delete(id));
      } else {
        // Select all active in view
        activeIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedContextIds(new Set());
  };

  const handleOpenCreate = () => {
    setEditingContext(null);
    setIsTableModalOpen(true);
  };

  const handleOpenEdit = (ctx: ServiceContextItem) => {
    setEditingContext(ctx);
    setIsTableModalOpen(true);
  };

  const handleOpenPreview = (ctx: ServiceContextItem) => {
    setPreviewContext(ctx);
    setIsPreviewModalOpen(true);
  };

  const handleOpenRotate = (ctx: ServiceContextItem) => {
    setRotatingContext(ctx);
    setIsRotateDialogOpen(true);
  };

  const handleRotateSuccess = (result: RotateQrTokenResponse) => {
    const label = rotatingContext?.label ?? 'context';
    const gen = String(result.generation ?? result.new_context_generation);
    setSuccessMessage(`QR code rotated successfully for ${label}. Context generation is now ${gen}.`);
    void fetchContexts();
    setTimeout(() => {
      setSuccessMessage(null);
    }, 6000);
  };

  const selectedOutletName = outlets.find((o) => o.id === selectedOutletId)?.name ?? 'Outlet';
  const selectionCount = selectedContextIds.size;
  const isOverBulkLimit = selectionCount > 50;

  // Build bulk print URL
  const bulkPrintUrl = useMemo(() => {
    const base = `/admin/tables/print?outlet_id=${encodeURIComponent(selectedOutletId)}`;
    if (selectionCount > 0) {
      const idsParam = Array.from(selectedContextIds).join(',');
      return `${base}&context_ids=${encodeURIComponent(idsParam)}`;
    }
    return base;
  }, [selectedOutletId, selectedContextIds, selectionCount]);

  return (
    <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '16px',
          marginBottom: '24px',
        }}
      >
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 700, color: '#111827', margin: 0 }}>
            Tables & Service Contexts
          </h1>
          <p style={{ fontSize: '14px', color: '#6b7280', margin: '4px 0 0 0' }}>
            Manage physical dining tables, counters, QR code stickers, and print sheets (ADM-003 & KG-03).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => {
              void fetchContexts();
            }}
            disabled={loading}
            title="Refresh table list"
            style={{
              padding: '9px 14px',
              fontSize: '14px',
              fontWeight: 500,
              color: '#374151',
              backgroundColor: '#ffffff',
              border: '1px solid #d1d5db',
              borderRadius: '8px',
              cursor: loading ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
            }}
          >
            ↻ Refresh
          </button>

          {selectionCount > 0 ? (
            <Link
              href={isOverBulkLimit ? '#' : bulkPrintUrl}
              onClick={(e) => {
                if (isOverBulkLimit) e.preventDefault();
              }}
              style={{
                padding: '9px 16px',
                fontSize: '14px',
                fontWeight: 600,
                color: isOverBulkLimit ? '#9ca3af' : '#ffffff',
                backgroundColor: isOverBulkLimit ? '#e5e7eb' : '#2563eb',
                border: 'none',
                borderRadius: '8px',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
                cursor: isOverBulkLimit ? 'not-allowed' : 'pointer',
              }}
            >
              🖨️ Print Selected Stickers ({String(selectionCount)})
            </Link>
          ) : (
            <Link
              href={bulkPrintUrl}
              style={{
                padding: '9px 16px',
                fontSize: '14px',
                fontWeight: 600,
                color: '#374151',
                backgroundColor: '#ffffff',
                border: '1px solid #d1d5db',
                borderRadius: '8px',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
              }}
            >
              🖨️ Print Sticker Sheet
            </Link>
          )}

          <button
            type="button"
            onClick={handleOpenCreate}
            style={{
              padding: '9px 18px',
              fontSize: '14px',
              fontWeight: 600,
              color: '#ffffff',
              backgroundColor: '#1f2937',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
            }}
          >
            + Add Table / Counter
          </button>
        </div>
      </div>

      {/* Notifications */}
      {successMessage && (
        <div
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            backgroundColor: '#ecfdf5',
            border: '1px solid #a7f3d0',
            borderRadius: '8px',
            color: '#065f46',
            fontSize: '14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>✓ {successMessage}</span>
          <button
            type="button"
            onClick={() => {
              setSuccessMessage(null);
            }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#065f46', fontSize: '16px' }}
          >
            ×
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            backgroundColor: '#fef2f2',
            border: '1px solid #f87171',
            borderRadius: '8px',
            color: '#b91c1c',
            fontSize: '14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => {
              void fetchContexts();
            }}
            style={{
              backgroundColor: '#b91c1c',
              color: '#ffffff',
              border: 'none',
              borderRadius: '4px',
              padding: '4px 10px',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Bulk Limit Exceeded Warning */}
      {isOverBulkLimit && (
        <div
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            backgroundColor: '#fef2f2',
            border: '1px solid #f87171',
            borderRadius: '8px',
            color: '#b91c1c',
            fontSize: '14px',
          }}
        >
          ⚠️ <strong>Maximum 50 contexts allowed per print sheet batch.</strong> You currently have {String(selectionCount)} selected. Please deselect some contexts to proceed with printing.
        </div>
      )}

      {/* Controls & Filter Bar */}
      <div
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          padding: '16px',
          border: '1px solid #e5e7eb',
          marginBottom: '20px',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '16px',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* Outlet Selector */}
          <div>
            <select
              value={selectedOutletId}
              onChange={(e) => {
                setSelectedOutletId(e.target.value);
                setSelectedContextIds(new Set());
              }}
              disabled={outlets.length === 0}
              style={{
                padding: '8px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                backgroundColor: '#ffffff',
                fontWeight: 500,
              }}
            >
              {outlets.length === 0 ? (
                <option value="">Loading outlets...</option>
              ) : (
                outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Type Filter */}
          <div>
            <select
              value={typeFilter}
              onChange={(e) => {
                const val = e.target.value;
                setTypeFilter(val === 'DineIn' ? 'DineIn' : val === 'Counter' ? 'Counter' : val === 'Takeaway' ? 'Takeaway' : 'All');
              }}
              style={{
                padding: '8px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                backgroundColor: '#ffffff',
              }}
            >
              <option value="All">All Types</option>
              <option value="DineIn">Dine In (Table)</option>
              <option value="Counter">Counter</option>
              <option value="Takeaway">Takeaway</option>
            </select>
          </div>

          {/* Status Filter */}
          <div>
            <select
              value={statusFilter}
              onChange={(e) => {
                const val = e.target.value;
                setStatusFilter(val === 'Active' ? 'Active' : val === 'Inactive' ? 'Inactive' : 'All');
              }}
              style={{
                padding: '8px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                backgroundColor: '#ffffff',
              }}
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active Only</option>
              <option value="Inactive">Inactive Only</option>
            </select>
          </div>

          {/* Search Input */}
          <div>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
              placeholder="Search label..."
              style={{
                padding: '8px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                width: '180px',
              }}
            />
          </div>
        </div>

        {/* Selection & Counts Bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '13px', color: '#6b7280' }}>
          {selectionCount > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  backgroundColor: isOverBulkLimit ? '#fee2e2' : '#eff6ff',
                  color: isOverBulkLimit ? '#b91c1c' : '#1d4ed8',
                  padding: '3px 8px',
                  borderRadius: '12px',
                  fontWeight: 600,
                  fontSize: '12px',
                }}
              >
                {String(selectionCount)} selected
              </span>
              <button
                type="button"
                onClick={handleClearSelection}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#6b7280',
                  textDecoration: 'underline',
                  cursor: 'pointer',
                  fontSize: '12px',
                }}
              >
                Clear
              </button>
            </div>
          )}

          <div>
            Showing <strong>{String(filteredContexts.length)}</strong>{' '}
            {filteredContexts.length === 1 ? 'context' : 'contexts'}
          </div>
        </div>
      </div>

      {/* Table Data Grid */}
      <div
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          border: '1px solid #e5e7eb',
          overflow: 'hidden',
          boxShadow: '0 1px 3px 0 rgba(0, 0, 0, 0.05)',
        }}
      >
        {loading ? (
          <div style={{ padding: '24px' }}>
            <div style={{ textAlign: 'center', color: '#6b7280', fontSize: '14px', marginBottom: '16px' }}>
              Loading service contexts...
            </div>
            {/* Skeleton Rows */}
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '16px',
                  padding: '16px 20px',
                  borderBottom: '1px solid #f3f4f6',
                  opacity: 0.6,
                }}
              >
                <div style={{ width: '18px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ width: '120px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ width: '80px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ width: '60px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ width: '90px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ width: '60px', height: '18px', backgroundColor: '#e5e7eb', borderRadius: '4px' }} />
                <div style={{ marginLeft: 'auto', width: '220px', height: '24px', backgroundColor: '#e5e7eb', borderRadius: '6px' }} />
              </div>
            ))}
          </div>
        ) : filteredContexts.length === 0 ? (
          <div style={{ padding: '64px', textAlign: 'center' }}>
            <p style={{ fontSize: '16px', color: '#374151', margin: '0 0 12px 0', fontWeight: 600 }}>
              No service contexts found.
            </p>
            <p style={{ fontSize: '13px', color: '#6b7280', margin: '0 0 20px 0' }}>
              Add physical dining tables or pickup counters to generate printable QR codes.
            </p>
            <button
              type="button"
              onClick={handleOpenCreate}
              style={{
                padding: '8px 16px',
                fontSize: '14px',
                fontWeight: 600,
                color: '#ffffff',
                backgroundColor: '#1f2937',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              Add First Table
            </button>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '14px' }}>
              <thead>
                <tr
                  style={{
                    backgroundColor: '#f9fafb',
                    borderBottom: '1px solid #e5e7eb',
                    color: '#4b5563',
                    fontSize: '12px',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                  }}
                >
                  <th style={{ padding: '14px 16px', width: '40px', textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={
                        activeFilteredContexts.length > 0 &&
                        activeFilteredContexts.every((c) => selectedContextIds.has(c.id))
                      }
                      onChange={handleSelectAllActive}
                      title="Select / deselect all active in view"
                      style={{ cursor: 'pointer' }}
                    />
                  </th>
                  <th style={{ padding: '14px 16px', fontWeight: 600 }}>Label</th>
                  <th style={{ padding: '14px 16px', fontWeight: 600 }}>Type</th>
                  <th style={{ padding: '14px 16px', fontWeight: 600 }}>Status</th>
                  <th style={{ padding: '14px 16px', fontWeight: 600 }}>QR Status</th>
                  <th style={{ padding: '14px 16px', fontWeight: 600 }}>Generation</th>
                  <th style={{ padding: '14px 16px', fontWeight: 600, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredContexts.map((ctx) => {
                  const type = ctx.context_type;
                  const isActive = ctx.is_active;
                  const qrStatus = ctx.has_active_qr ? 'Active' : 'Revoked';
                  const gen = String(ctx.context_generation);
                  const isSelected = selectedContextIds.has(ctx.id);

                  return (
                    <tr
                      key={ctx.id}
                      style={{
                        borderBottom: '1px solid #f3f4f6',
                        backgroundColor: isSelected ? '#f8faff' : 'transparent',
                        transition: 'background-color 0.15s ease',
                      }}
                    >
                      {/* Checkbox */}
                      <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={!isActive}
                          onChange={() => {
                            handleToggleSelect(ctx.id);
                          }}
                          title={isActive ? `Select ${ctx.label}` : 'Cannot select inactive context for printing'}
                          style={{ cursor: isActive ? 'pointer' : 'not-allowed' }}
                        />
                      </td>

                      {/* Label */}
                      <td style={{ padding: '14px 16px', fontWeight: 600, color: '#111827' }}>
                        {ctx.label}
                      </td>

                      {/* Context Type */}
                      <td style={{ padding: '14px 16px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: '4px',
                            fontSize: '12px',
                            fontWeight: 500,
                            backgroundColor: type === 'DineIn' ? '#eff6ff' : '#f3f4f6',
                            color: type === 'DineIn' ? '#1d4ed8' : '#374151',
                          }}
                        >
                          {type === 'DineIn' ? 'Dine In' : type}
                        </span>
                      </td>

                      {/* Active Status */}
                      <td style={{ padding: '14px 16px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: '9999px',
                            fontSize: '12px',
                            fontWeight: 600,
                            backgroundColor: isActive ? '#ecfdf5' : '#fef2f2',
                            color: isActive ? '#065f46' : '#991b1b',
                          }}
                        >
                          {isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>

                      {/* QR Status */}
                      <td style={{ padding: '14px 16px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: '4px',
                            fontSize: '12px',
                            fontWeight: 500,
                            backgroundColor: qrStatus === 'Active' ? '#f0fdf4' : '#fef2f2',
                            color: qrStatus === 'Active' ? '#166534' : '#991b1b',
                          }}
                        >
                          {qrStatus === 'Active' ? '● QR Ready' : 'Revoked'}
                        </span>
                      </td>

                      {/* Context Generation */}
                      <td style={{ padding: '14px 16px', color: '#6b7280', fontSize: '13px' }}>
                        Gen {gen}
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                          <button
                            type="button"
                            onClick={() => {
                              handleOpenPreview(ctx);
                            }}
                            title="Preview and reprint single QR sticker"
                            style={{
                              padding: '5px 10px',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: '#374151',
                              backgroundColor: '#ffffff',
                              border: '1px solid #d1d5db',
                              borderRadius: '6px',
                              cursor: 'pointer',
                            }}
                          >
                            View QR
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              handleOpenEdit(ctx);
                            }}
                            title="Edit context details"
                            style={{
                              padding: '5px 10px',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: '#374151',
                              backgroundColor: '#ffffff',
                              border: '1px solid #d1d5db',
                              borderRadius: '6px',
                              cursor: 'pointer',
                            }}
                          >
                            Edit
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              handleOpenPreview(ctx);
                            }}
                            title="Print sticker for this context"
                            style={{
                              padding: '5px 10px',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: '#1f2937',
                              backgroundColor: '#f3f4f6',
                              border: '1px solid #d1d5db',
                              borderRadius: '6px',
                              cursor: 'pointer',
                            }}
                          >
                            Print
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              handleOpenRotate(ctx);
                            }}
                            disabled={isCashier}
                            title={isCashier ? 'Manager authority required' : 'Revoke and rotate QR code'}
                            style={{
                              padding: '5px 10px',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: isCashier ? '#9ca3af' : '#b91c1c',
                              backgroundColor: isCashier ? '#f3f4f6' : '#fff5f5',
                              border: isCashier ? '1px solid #e5e7eb' : '1px solid #fecaca',
                              borderRadius: '6px',
                              cursor: isCashier ? 'not-allowed' : 'pointer',
                            }}
                          >
                            Revoke & Rotate
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modals */}
      <TableModal
        isOpen={isTableModalOpen}
        onClose={() => {
          setIsTableModalOpen(false);
        }}
        onSuccess={() => {
          void fetchContexts();
        }}
        context={editingContext}
        outlets={outlets}
        currentOutletId={selectedOutletId}
        apiClient={apiClient}
        staffSessionToken={staffSessionToken}
      />

      <QrPreviewModal
        isOpen={isPreviewModalOpen}
        onClose={() => {
          setIsPreviewModalOpen(false);
        }}
        context={previewContext}
        outletName={selectedOutletName}
        apiClient={apiClient}
        staffSessionToken={staffSessionToken}
      />

      <QrRotateDialog
        isOpen={isRotateDialogOpen}
        onClose={() => {
          setIsRotateDialogOpen(false);
        }}
        onSuccess={handleRotateSuccess}
        context={rotatingContext}
        apiClient={apiClient}
        staffSessionToken={staffSessionToken}
        userRole={userRole}
      />
    </div>
  );
};
