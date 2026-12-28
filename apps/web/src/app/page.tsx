import React from 'react';
import Link from 'next/link';

export default function HomePage() {
  return (
    <main
      style={{
        minHeight: '100vh',
        backgroundColor: '#F8FAFC',
        color: '#0F172A',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top Brand Bar */}
      <header
        style={{
          backgroundColor: '#FFFFFF',
          borderBottom: '1px solid #E2E8F0',
          padding: '16px 24px',
        }}
      >
        <div
          style={{
            maxWidth: '1080px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '34px',
                height: '34px',
                borderRadius: '10px',
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                fontWeight: 800,
                fontSize: '15px',
              }}
            >
              A
            </span>
            <span style={{ fontSize: '17px', fontWeight: 800, letterSpacing: '-0.02em' }}>
              ASSO QR ORDER
            </span>
          </div>

          <Link
            href="/login"
            style={{
              padding: '8px 16px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
              color: '#0F172A',
              fontSize: '13px',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            Staff Sign In
          </Link>
        </div>
      </header>

      {/* Customer Ordering Hero */}
      <section
        style={{
          flex: 1,
          maxWidth: '1080px',
          width: '100%',
          margin: '0 auto',
          padding: '48px 24px 56px',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            backgroundColor: '#0F172A',
            color: '#FFFFFF',
            borderRadius: '24px',
            padding: '40px 32px',
            marginBottom: '32px',
            boxShadow: '0 16px 36px rgba(15, 23, 42, 0.14)',
          }}
        >
          <div
            style={{
              display: 'inline-block',
              fontSize: '12px',
              fontWeight: 700,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: '#93C5FD',
              marginBottom: '12px',
            }}
          >
            Fast QR Table &amp; Cinema Seat Ordering
          </div>
          <h1
            style={{
              margin: '0 0 14px 0',
              fontSize: 'clamp(28px, 4vw, 40px)',
              fontWeight: 800,
              lineHeight: 1.15,
              letterSpacing: '-0.025em',
            }}
          >
            Order directly from your table or cinema seat
          </h1>
          <p
            style={{
              margin: '0 0 28px 0',
              maxWidth: '620px',
              fontSize: '16px',
              lineHeight: 1.6,
              color: '#CBD5E1',
            }}
          >
            Browse live menus, customize your items, place your order in seconds, and track preparation
            and delivery in real time—no app download required.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
            <Link
              href="/order"
              style={{
                padding: '14px 24px',
                borderRadius: '12px',
                backgroundColor: '#2563EB',
                color: '#FFFFFF',
                fontSize: '15px',
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-block',
              }}
            >
              Start Cinema Ordering
            </Link>
            <Link
              href="/customer"
              style={{
                padding: '14px 24px',
                borderRadius: '12px',
                backgroundColor: 'rgba(255, 255, 255, 0.1)',
                border: '1px solid rgba(255, 255, 255, 0.22)',
                color: '#FFFFFF',
                fontSize: '15px',
                fontWeight: 600,
                textDecoration: 'none',
                display: 'inline-block',
              }}
            >
              Scan Table QR
            </Link>
          </div>
        </div>

        {/* Ordering Modes */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '20px',
            marginBottom: '40px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E2E8F0',
              borderRadius: '16px',
              padding: '24px',
            }}
          >
            <h2 style={{ margin: '0 0 8px 0', fontSize: '17px', fontWeight: 700 }}>
              Cinema Seat Delivery
            </h2>
            <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: '#475569', lineHeight: 1.55 }}>
              Select your cinema location, screen, and seat number to receive snacks and beverages
              directly at your seat.
            </p>
            <Link
              href="/order"
              style={{ fontSize: '14px', fontWeight: 700, color: '#2563EB', textDecoration: 'none' }}
            >
              Choose Cinema &amp; Seat →
            </Link>
          </div>

          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E2E8F0',
              borderRadius: '16px',
              padding: '24px',
            }}
          >
            <h2 style={{ margin: '0 0 8px 0', fontSize: '17px', fontWeight: 700 }}>
              Restaurant Table QR
            </h2>
            <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: '#475569', lineHeight: 1.55 }}>
              Scan the QR code placed at your table or counter to view the outlet menu and track
              kitchen updates.
            </p>
            <Link
              href="/customer"
              style={{ fontSize: '14px', fontWeight: 700, color: '#2563EB', textDecoration: 'none' }}
            >
              Open Table QR Entry →
            </Link>
          </div>
        </div>

        {/* Staff Operations Footer */}
        <div
          style={{
            borderTop: '1px solid #E2E8F0',
            paddingTop: '24px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            fontSize: '13px',
            color: '#64748B',
          }}
        >
          <span>ASSO QR ORDER — Ordering &amp; Billing Platform</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px' }}>
            <Link href="/login" style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Staff Login
            </Link>
            <Link href="/staff/orders" style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              POS Inbox
            </Link>
            <Link href="/staff/kds" style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Kitchen Display
            </Link>
            <Link href="/admin" style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Admin Console
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
