'use client';

/**
 * apps/web/src/components/customer/UniversalCinemaOrderView.tsx
 *
 * Permanent Universal Cinema QR Landing & Destination Selection Flow (/order).
 * Authority: PO-DIR-ASSO-DEV-DAY-2-CINEMA-UNIVERSAL-QR-FRONTEND-01
 *
 * Flow:
 * 1. On mount, recovers any active server-authoritative guest session via GET /customer/v1/universal/session.
 * 2. If active cinema session exists, renders MenuCatalogView in universalMode.
 * 3. Otherwise guides customer through:
 *    Step A: Select Cinema (GET /customer/v1/universal/cinemas)
 *    Step B: Select Screen (strictly scoped to selected cinema outlet)
 *    Step C: Enter & normalize Seat Number (uppercase, ^[A-Z]{1,3}-?[0-9]{1,3}$, max 10)
 *    Step D: Review & Confirm -> POST /customer/v1/universal/session (HttpOnly cookie)
 */

import type { UniversalCinemaOutlet } from '@asso/api-client';
import { useCallback, useEffect, useMemo, useState, type FC, type FormEvent } from 'react';

import { useCustomerSession } from '../../context/CustomerSessionContext';
import { MenuCatalogView } from './MenuCatalogView';

const SEAT_REGEX = /^[A-Z]{1,3}-?[0-9]{1,3}$/;

export function normalizeSeatInput(raw: string): string {
  return raw.trim().toUpperCase();
}

export function validateSeatInput(normalizedSeat: string): string | null {
  if (!normalizedSeat) {
    return 'Please enter your seat number (for example: A5, A-12, or G14).';
  }
  if (normalizedSeat.length > 10 || !SEAT_REGEX.test(normalizedSeat)) {
    return 'Invalid seat format. Use 1–3 letters followed by 1–3 digits (e.g. A5, A-12, G14).';
  }
  return null;
}

export const UniversalCinemaOrderView: FC = () => {
  const {
    apiClient,
    session,
    establishUniversalSession,
    recoverUniversalSession,
    clearSession,
  } = useCustomerSession();

  const [checkingSession, setCheckingSession] = useState<boolean>(true);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<boolean>(false);

  const [cinemas, setCinemas] = useState<UniversalCinemaOutlet[]>([]);
  const [loadingCinemas, setLoadingCinemas] = useState<boolean>(false);
  const [cinemasError, setCinemasError] = useState<string | null>(null);

  const [selectedOutletId, setSelectedOutletId] = useState<string>('');
  const [selectedScreenId, setSelectedScreenId] = useState<string>('');
  const [seatInput, setSeatInput] = useState<string>('');
  const [seatError, setSeatError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<boolean>(false);
  const [submittingSession, setSubmittingSession] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadCinemas = useCallback(async () => {
    setLoadingCinemas(true);
    setCinemasError(null);
    try {
      const res = await apiClient.listUniversalCinemas();
      setCinemas(res.cinemas ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load participating cinemas.';
      setCinemasError(msg);
    } finally {
      setLoadingCinemas(false);
    }
  }, [apiClient]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setCheckingSession(true);
      const recovered = await recoverUniversalSession();
      if (cancelled) return;
      setCheckingSession(false);
      if (!recovered) {
        void loadCinemas();
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadCinemas, recoverUniversalSession]);

  const selectedCinema = useMemo(
    () => cinemas.find((c) => c.outlet_id === selectedOutletId) ?? null,
    [cinemas, selectedOutletId],
  );

  const selectedScreen = useMemo(
    () => selectedCinema?.screens.find((s) => s.id === selectedScreenId) ?? null,
    [selectedCinema, selectedScreenId],
  );

  const normalizedSeat = normalizeSeatInput(seatInput);

  const handleSelectCinema = (outletId: string) => {
    setSelectedOutletId(outletId);
    setSelectedScreenId('');
    setSeatError(null);
    setReviewing(false);
    setSubmitError(null);
  };

  const handleSelectScreen = (screenId: string) => {
    setSelectedScreenId(screenId);
    setSeatError(null);
    setReviewing(false);
    setSubmitError(null);
  };

  const handleReviewSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!selectedCinema || !selectedScreen) {
      setSeatError('Please select a cinema location and screen first.');
      return;
    }
    const err = validateSeatInput(normalizedSeat);
    if (err) {
      setSeatError(err);
      return;
    }
    setSeatError(null);
    setReviewing(true);
  };

  const handleConfirmSession = async () => {
    if (!selectedCinema || !selectedScreen || submittingSession) return;
    const err = validateSeatInput(normalizedSeat);
    if (err) {
      setSeatError(err);
      setReviewing(false);
      return;
    }

    setSubmittingSession(true);
    setSubmitError(null);
    setSessionExpiredNotice(false);
    try {
      await establishUniversalSession({
        tenant_id: selectedCinema.tenant_id,
        outlet_id: selectedCinema.outlet_id,
        screen_id: selectedScreen.id,
        seat_number: normalizedSeat,
      });
    } catch (errObj: unknown) {
      const msg =
        errObj instanceof Error ? errObj.message : 'Unable to start your cinema ordering session.';
      setSubmitError(msg);
    } finally {
      setSubmittingSession(false);
    }
  };

  const handleChangeDestination = useCallback(() => {
    clearSession();
    setReviewing(false);
    setSubmitError(null);
    void loadCinemas();
  }, [clearSession, loadCinemas]);

  const handleSessionExpired = useCallback(() => {
    clearSession();
    setSessionExpiredNotice(true);
    setReviewing(false);
    void loadCinemas();
  }, [clearSession, loadCinemas]);

  if (checkingSession) {
    return (
      <div style={{ maxWidth: '520px', margin: '48px auto', padding: '0 16px' }}>
        <div
          data-testid="universal-session-checking"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            padding: '32px 24px',
            border: '1px solid #E2E8F0',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A', marginBottom: '6px' }}>
            ASSO Seat Delivery
          </div>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Checking your cinema seat session...
          </p>
        </div>
      </div>
    );
  }

  if (session && session.qrToken === 'universal-cinema' && session.cinemaDestination) {
    return (
      <MenuCatalogView
        token="universal-cinema"
        universalMode
        onChangeDestination={handleChangeDestination}
        onSessionExpired={handleSessionExpired}
      />
    );
  }

  return (
    <div style={{ maxWidth: '560px', margin: '24px auto', padding: '0 16px 48px' }}>
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '22px',
          border: '1px solid #E2E8F0',
          boxShadow: '0 10px 30px rgba(15, 23, 42, 0.06)',
          padding: '24px 20px',
        }}
      >
        <div style={{ marginBottom: '20px' }}>
          <span
            style={{
              display: 'inline-block',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: '#3730A3',
              backgroundColor: '#EEF2FF',
              borderRadius: '999px',
              padding: '4px 10px',
              marginBottom: '8px',
            }}
          >
            ASSO Universal QR Order
          </span>
          <h1 style={{ fontSize: '22px', fontWeight: 800, color: '#0F172A', margin: '0 0 6px 0' }}>
            Order Snacks to Your Seat
          </h1>
          <p style={{ fontSize: '13px', color: '#475569', margin: 0, lineHeight: 1.5 }}>
            Select your cinema, screen, and seat number to view the menu and order directly to your seat.
          </p>
        </div>

        {sessionExpiredNotice && (
          <div
            role="alert"
            data-testid="universal-session-expired-alert"
            style={{
              backgroundColor: '#FEF3C7',
              border: '1px solid #F59E0B',
              borderRadius: '12px',
              padding: '12px 14px',
              marginBottom: '18px',
              color: '#92400E',
              fontSize: '13px',
              fontWeight: 600,
            }}
          >
            Your cinema ordering session expired or was cleared. Please reselect your cinema, screen, and seat to continue.
          </div>
        )}

        {/* Step A: Select Cinema */}
        <section style={{ marginBottom: '20px' }}>
          <h2 style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', margin: '0 0 8px 0' }}>
            1. Select Cinema Location
          </h2>

          {loadingCinemas && (
            <div data-testid="cinemas-loading" style={{ fontSize: '13px', color: '#64748B', padding: '10px 0' }}>
              Loading participating cinema locations...
            </div>
          )}

          {!loadingCinemas && cinemasError && (
            <div
              role="alert"
              data-testid="cinemas-error"
              style={{
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '12px',
                padding: '12px',
                color: '#991B1B',
                fontSize: '13px',
              }}
            >
              <div style={{ marginBottom: '8px' }}>{cinemasError}</div>
              <button
                type="button"
                onClick={() => void loadCinemas()}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#991B1B',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            </div>
          )}

          {!loadingCinemas && !cinemasError && cinemas.length === 0 && (
            <div
              data-testid="cinemas-empty"
              style={{
                backgroundColor: '#F8FAFC',
                border: '1px solid #E2E8F0',
                borderRadius: '12px',
                padding: '14px',
                color: '#475569',
                fontSize: '13px',
              }}
            >
              No cinema locations are currently accepting universal QR orders. Please check with the cinema staff.
            </div>
          )}

          {!loadingCinemas && !cinemasError && cinemas.length > 0 && (
            <div style={{ display: 'grid', gap: '8px' }}>
              {cinemas.map((cinema) => {
                const isSelected = cinema.outlet_id === selectedOutletId;
                return (
                  <button
                    key={cinema.outlet_id}
                    type="button"
                    data-testid={`cinema-option-${cinema.outlet_id}`}
                    onClick={() => handleSelectCinema(cinema.outlet_id)}
                    style={{
                      textAlign: 'left',
                      padding: '12px 14px',
                      borderRadius: '12px',
                      border: isSelected ? '2px solid #4338CA' : '1px solid #CBD5E1',
                      backgroundColor: isSelected ? '#EEF2FF' : '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A' }}>
                      {cinema.outlet_name}
                    </div>
                    <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                      {cinema.tenant_name} • {cinema.screens.length}{' '}
                      {cinema.screens.length === 1 ? 'screen' : 'screens'}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Step B: Select Screen */}
        {selectedCinema && (
          <section style={{ marginBottom: '20px' }}>
            <h2 style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', margin: '0 0 8px 0' }}>
              2. Select Screen
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '8px' }}>
              {selectedCinema.screens.map((screen) => {
                const isSelected = screen.id === selectedScreenId;
                return (
                  <button
                    key={screen.id}
                    type="button"
                    data-testid={`screen-option-${screen.id}`}
                    onClick={() => handleSelectScreen(screen.id)}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: isSelected ? '2px solid #4338CA' : '1px solid #CBD5E1',
                      backgroundColor: isSelected ? '#EEF2FF' : '#FFFFFF',
                      color: '#0F172A',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                  >
                    {screen.screen_label}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Step C: Enter Seat Number */}
        {selectedCinema && selectedScreen && !reviewing && (
          <form onSubmit={handleReviewSubmit}>
            <h2 style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', margin: '0 0 6px 0' }}>
              3. Enter Your Seat Number
            </h2>
            <p style={{ fontSize: '12px', color: '#64748B', margin: '0 0 10px 0' }}>
              Examples: <strong>A5</strong>, <strong>A-12</strong>, or <strong>G14</strong>
            </p>
            <input
              type="text"
              data-testid="seat-number-input"
              aria-label="Seat number"
              value={seatInput}
              onChange={(e) => {
                setSeatInput(e.target.value.toUpperCase());
                setSeatError(null);
              }}
              placeholder="e.g. A5"
              maxLength={10}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '12px 14px',
                borderRadius: '12px',
                border: seatError ? '1px solid #DC2626' : '1px solid #CBD5E1',
                fontSize: '16px',
                fontWeight: 700,
                textTransform: 'uppercase',
                marginBottom: '8px',
              }}
            />
            {seatError && (
              <div
                role="alert"
                data-testid="seat-validation-error"
                style={{ fontSize: '12px', color: '#B91C1C', fontWeight: 600, marginBottom: '10px' }}
              >
                {seatError}
              </div>
            )}
            <button
              type="submit"
              data-testid="review-destination-btn"
              style={{
                width: '100%',
                padding: '13px 18px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Review Seat &amp; Continue
            </button>
          </form>
        )}

        {/* Step D: Review & Establish Session */}
        {selectedCinema && selectedScreen && reviewing && (
          <div
            data-testid="destination-review-card"
            style={{
              backgroundColor: '#F8FAFC',
              border: '1px solid #CBD5E1',
              borderRadius: '14px',
              padding: '16px',
            }}
          >
            <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: '8px' }}>
              Confirm Delivery Destination
            </div>
            <div style={{ fontSize: '14px', color: '#0F172A', lineHeight: 1.6, marginBottom: '14px' }}>
              <div><strong>Cinema:</strong> {selectedCinema.outlet_name}</div>
              <div><strong>Screen:</strong> {selectedScreen.screen_label}</div>
              <div><strong>Seat:</strong> {normalizedSeat}</div>
            </div>

            {submitError && (
              <div
                role="alert"
                data-testid="universal-session-submit-error"
                style={{ fontSize: '12px', color: '#B91C1C', fontWeight: 600, marginBottom: '10px' }}
              >
                {submitError}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                disabled={submittingSession}
                onClick={() => setReviewing(false)}
                style={{
                  flex: 1,
                  padding: '11px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#334155',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Edit Seat
              </button>
              <button
                type="button"
                data-testid="confirm-universal-session-btn"
                disabled={submittingSession}
                onClick={() => void handleConfirmSession()}
                style={{
                  flex: 2,
                  padding: '11px 14px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#4338CA',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: submittingSession ? 'wait' : 'pointer',
                }}
              >
                {submittingSession ? 'Starting Session...' : 'Start Ordering'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
