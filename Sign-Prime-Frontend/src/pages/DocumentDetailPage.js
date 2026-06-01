import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { formatDistanceToNow } from 'date-fns';
import toast from 'react-hot-toast';
import Layout from '../components/Layout';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

const DEFAULT_PAGE_WIDTH = 820;

export default function DocumentDetailPage() {
  const { docId } = useParams();
  const navigate = useNavigate();

  const [doc, setDoc] = useState(null);
  const [activities, setActivities] = useState([]);
  const [locations, setLocations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('overview');
  const [sendModal, setSendModal] = useState(false);
  const [sendMessage, setSendMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [savingLocs, setSavingLocs] = useState(false);
  const [dragging, setDragging] = useState(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfWidth, setPdfWidth] = useState(DEFAULT_PAGE_WIDTH);
  const [selectedRecipientIndex, setSelectedRecipientIndex] = useState(0);

  const pdfContainerRef = useRef(null);
  const pdfPageRefs = useRef({});

  const previewUrl = `http://localhost:5000/api/documents/${docId}/preview`;

  const load = useCallback(async () => {
    if (!docId) {
      toast.error('Invalid document ID');
      navigate('/');
      return;
    }

    try {
      setLoading(true);

      const docRes = await api.get(`/documents/${docId}`);
      const docData = docRes.data;

      setDoc(docData);
      setSendMessage(docData?.message ?? '');

      setLocations(
        Array.isArray(docData?.sign_locations)
          ? docData.sign_locations.map((loc, index) => ({
              id: loc.id || `${Date.now()}-${index}`,
              type: loc.type || 'signature',
              page: Number(loc.page || 1),
              x: Number(loc.x ?? 50),
              y: Number(loc.y ?? 50),
              width: Number(loc.width || (loc.type === 'datetime' ? 220 : 160)),
              height: Number(loc.height || 48),
              widthPercent: Number(loc.widthPercent || 0),
              heightPercent: Number(loc.heightPercent || 0),
              coordinateMode: loc.coordinateMode || 'page-relative',
              recipientIndex: Number(loc.recipientIndex ?? 0),
              recipientEmail: loc.recipientEmail || loc.recipient_email || docData?.recipients?.[Number(loc.recipientIndex ?? 0)]?.email || docData?.recipients?.[0]?.email || '',
              recipientName: loc.recipientName || loc.recipient_name || docData?.recipients?.[Number(loc.recipientIndex ?? 0)]?.name || docData?.recipients?.[0]?.name || '',
              label:
                loc.label ||
                (loc.type === 'datetime'
                  ? `Date & Time ${index + 1}`
                  : `Signature ${index + 1}`),
            }))
          : []
      );

      try {
        const actRes = await api.get(`/documents/${docId}/activities`);
        setActivities(Array.isArray(actRes.data) ? actRes.data : []);
      } catch (activityErr) {
        console.error(
          'Activities load failed:',
          activityErr.response?.data || activityErr.message
        );
        setActivities([]);
      }
    } catch (err) {
      console.error('Document load failed:', err.response?.data || err.message);
      toast.error(err.response?.data?.error || 'Failed to load document');
      navigate('/');
    } finally {
      setLoading(false);
    }
  }, [docId, navigate]);

  const loadPdfPageCount = useCallback(async () => {
    try {
      const res = await api.get(`/documents/${docId}/page-count`);

      if (res.data?.pages) {
        setPdfPageCount(Number(res.data.pages));
      }
    } catch (err) {
      console.error(
        'PDF page count load failed:',
        err.response?.data || err.message
      );
      setPdfPageCount(1);
    }
  }, [docId]);

  useEffect(() => {
    load();
    loadPdfPageCount();
  }, [load, loadPdfPageCount]);

  const updatePdfWidth = useCallback(() => {
    const container = pdfContainerRef.current;
    if (!container) return;

    const nextWidth = Math.max(
      320,
      Math.min(DEFAULT_PAGE_WIDTH, container.clientWidth - 24)
    );

    setPdfWidth(nextWidth);
  }, []);

  useEffect(() => {
    if (tab !== 'locations') return;

    updatePdfWidth();
    window.addEventListener('resize', updatePdfWidth);

    return () => window.removeEventListener('resize', updatePdfWidth);
  }, [tab, updatePdfWidth]);

  const getPageFromPoint = (clientY, fallbackPage = 1) => {
    for (let page = 1; page <= pdfPageCount; page += 1) {
      const pageEl = pdfPageRefs.current[page];
      if (!pageEl) continue;

      const rect = pageEl.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) {
        return { page, rect };
      }
    }

    const fallbackEl = pdfPageRefs.current[fallbackPage] || pdfPageRefs.current[1];
    return {
      page: fallbackPage,
      rect: fallbackEl?.getBoundingClientRect() || null,
    };
  };

  const getVisiblePlacement = (type) => {
    const container = pdfContainerRef.current;

    if (!container) {
      return {
        x: 45,
        y: type === 'datetime' ? 62 : 50,
        page: 1,
      };
    }

    const containerRect = container.getBoundingClientRect();
    const visibleMiddleY = containerRect.top + container.clientHeight / 2;
    const current = getPageFromPoint(visibleMiddleY, 1);

    if (!current.rect) {
      return {
        x: 45,
        y: type === 'datetime' ? 62 : 50,
        page: 1,
      };
    }

    const yPercent =
      ((visibleMiddleY - current.rect.top) / current.rect.height) * 100;

    return {
      x: 45,
      y: Math.max(2, Math.min(96, yPercent)),
      page: current.page,
    };
  };

  const addLocation = (type = 'signature') => {
    const recipients = Array.isArray(doc?.recipients) ? doc.recipients : [];
    if (!recipients.length) {
      toast.error('Add recipients before placing fields');
      return;
    }

    const selectedRecipient = recipients[selectedRecipientIndex] || recipients[0];
    const count = locations.filter((l) => l.type === type && l.recipientEmail === selectedRecipient.email).length + 1;
    const placement = getVisiblePlacement(type);
    const width = type === 'datetime' ? 220 : 160;
    const height = 48;
    const pageEl = pdfPageRefs.current[placement.page];
    const pageRect = pageEl?.getBoundingClientRect();

    const newLoc = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      type,
      page: placement.page,
      x: placement.x,
      y: placement.y,
      width,
      height,
      widthPercent: pageRect ? (width / pageRect.width) * 100 : 0,
      heightPercent: pageRect ? (height / pageRect.height) * 100 : 0,
      coordinateMode: 'page-relative',
      recipientIndex: selectedRecipientIndex,
      recipientEmail: selectedRecipient.email || '',
      recipientName: selectedRecipient.name || selectedRecipient.email || '',
      label:
        type === 'datetime'
          ? `Date & Time ${count}`
          : `Signature ${count}`,
    };

    setLocations((prev) => [...prev, newLoc]);
  };

  const removeLocation = (id) => {
    setLocations((prev) => prev.filter((l) => l.id !== id));
  };

  const updateLocation = (id, changes) => {
    setLocations((prev) =>
      prev.map((loc) => (loc.id === id ? { ...loc, ...changes } : loc))
    );
  };

  const prepareLocationsForSave = () => {
    return locations.map((loc) => {
      const page = Number(loc.page || 1);
      const pageEl = pdfPageRefs.current[page];
      const pageRect = pageEl?.getBoundingClientRect();

      return {
        ...loc,
        page,
        x: Number(loc.x || 0),
        y: Number(loc.y || 0),
        width: Number(loc.width || (loc.type === 'datetime' ? 220 : 160)),
        height: Number(loc.height || 48),
        widthPercent: pageRect
          ? (Number(loc.width || 0) / pageRect.width) * 100
          : Number(loc.widthPercent || 0),
        heightPercent: pageRect
          ? (Number(loc.height || 0) / pageRect.height) * 100
          : Number(loc.heightPercent || 0),
        coordinateMode: 'page-relative',
        recipientIndex: Number(loc.recipientIndex ?? 0),
        recipientEmail: loc.recipientEmail || loc.recipient_email || doc?.recipients?.[Number(loc.recipientIndex ?? 0)]?.email || doc?.recipients?.[0]?.email || '',
        recipientName: loc.recipientName || loc.recipient_name || doc?.recipients?.[Number(loc.recipientIndex ?? 0)]?.name || doc?.recipients?.[0]?.name || '',
      };
    });
  };

  const saveLocations = async () => {
    setSavingLocs(true);

    try {
      const preparedLocations = prepareLocationsForSave();

      await api.put(`/documents/${docId}/locations`, {
        locations: preparedLocations,
      });

      toast.success('Signature locations saved!');

      setLocations(preparedLocations);

      setDoc((prev) => ({
        ...prev,
        sign_locations: preparedLocations,
      }));
    } catch (err) {
      console.error('Save locations failed:', err.response?.data || err.message);
      toast.error(err.response?.data?.error || 'Failed to save locations');
    } finally {
      setSavingLocs(false);
    }
  };

  const handleSend = async () => {
    setSending(true);

    try {
      await api.post(`/documents/${docId}/send`, { message: sendMessage });
      toast.success('Document sent to all recipients!');
      setSendModal(false);
      load();
    } catch (err) {
      console.error('Send failed:', err.response?.data || err.message);
      toast.error(err.response?.data?.error || 'Failed to send');
    } finally {
      setSending(false);
    }
  };

  const handleDownload = async () => {
    try {
      const res = await api.get(`/documents/${docId}/download`);

      if (!res.data?.pdf_url) {
        toast.error('No PDF available for download');
        return;
      }

      window.open(res.data.pdf_url, '_blank');
      toast.success('Opening document...');
    } catch (err) {
      console.error('Download failed:', err.response?.data || err.message);
      toast.error(err.response?.data?.error || 'Download failed');
    }
  };

  const handleMouseDown = (e, id) => {
    e.preventDefault();
    e.stopPropagation();

    const rect = e.currentTarget.getBoundingClientRect();

    setDragOffset({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });

    setDragging(id);
  };

  const handleMouseMove = useCallback(
    (e) => {
      if (!dragging) return;

      const loc = locations.find((l) => l.id === dragging);
      if (!loc) return;

      const currentPage = getPageFromPoint(e.clientY, Number(loc.page || 1));
      if (!currentPage.rect) return;

      const rawX =
        ((e.clientX - currentPage.rect.left - dragOffset.x) /
          currentPage.rect.width) *
        100;

      const rawY =
        ((e.clientY - currentPage.rect.top - dragOffset.y) /
          currentPage.rect.height) *
        100;

      const maxX = 100 - (Number(loc.width || 0) / currentPage.rect.width) * 100;
      const maxY = 100 - (Number(loc.height || 0) / currentPage.rect.height) * 100;

      const safeX = Math.max(0, Math.min(maxX, rawX));
      const safeY = Math.max(0, Math.min(maxY, rawY));

      updateLocation(dragging, {
        x: safeX,
        y: safeY,
        page: currentPage.page,
        widthPercent: (Number(loc.width || 0) / currentPage.rect.width) * 100,
        heightPercent: (Number(loc.height || 0) / currentPage.rect.height) * 100,
        coordinateMode: 'page-relative',
      });
    },
    [dragging, dragOffset, locations, pdfPageCount]
  );

  const handleMouseUp = useCallback(() => {
    setDragging(null);
  }, []);

  useEffect(() => {
    if (!dragging) return;

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [dragging, handleMouseMove, handleMouseUp]);

  const renderLocationMarker = (loc) => (
    <div
      key={loc.id}
      className={`sign-marker ${loc.type === 'datetime' ? 'date-marker' : ''}`}
      style={{
        left: `${loc.x}%`,
        top: `${loc.y}%`,
        width: loc.width,
        height: loc.height,
        position: 'absolute',
        zIndex: 10,
        cursor: dragging === loc.id ? 'grabbing' : 'grab',
      }}
      onMouseDown={(e) => handleMouseDown(e, loc.id)}
    >
      <span
        style={{
          fontSize: 11,
          pointerEvents: 'none',
          textAlign: 'center',
          padding: '0 8px',
        }}
      >
        {loc.type === 'datetime' ? '🕒' : '✍'} {loc.label}
        <br />
        <small style={{ fontSize: 9, opacity: 0.85 }}>
          {loc.recipientName || loc.recipientEmail || 'Unassigned'}
        </small>
      </span>

      <button
        onClick={(e) => {
          e.stopPropagation();
          removeLocation(loc.id);
        }}
        style={{
          position: 'absolute',
          top: -10,
          right: -10,
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: 'var(--danger)',
          border: 'none',
          color: 'white',
          cursor: 'pointer',
          fontSize: 14,
          lineHeight: '22px',
          padding: 0,
          zIndex: 11,
        }}
      >
        ×
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          updateLocation(loc.id, { width: loc.width + 20 });
        }}
        style={{
          position: 'absolute',
          bottom: -12,
          right: 28,
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: 'var(--success)',
          border: 'none',
          color: '#fff',
          cursor: 'pointer',
          fontSize: 14,
          fontWeight: 700,
          zIndex: 11,
        }}
      >
        +
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          updateLocation(loc.id, {
            width: Math.max(100, loc.width - 20),
          });
        }}
        style={{
          position: 'absolute',
          bottom: -12,
          right: 2,
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: 'var(--warning)',
          border: 'none',
          color: '#fff',
          cursor: 'pointer',
          fontSize: 14,
          fontWeight: 700,
          zIndex: 11,
        }}
      >
        −
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          updateLocation(loc.id, { height: loc.height + 10 });
        }}
        style={{
          position: 'absolute',
          bottom: -12,
          left: 2,
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: 'var(--primary)',
          border: 'none',
          color: '#fff',
          cursor: 'pointer',
          fontSize: 14,
          fontWeight: 700,
          zIndex: 11,
        }}
      >
        ↑
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          updateLocation(loc.id, {
            height: Math.max(40, loc.height - 10),
          });
        }}
        style={{
          position: 'absolute',
          bottom: -12,
          left: 28,
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: 'var(--accent)',
          border: 'none',
          color: '#fff',
          cursor: 'pointer',
          fontSize: 14,
          fontWeight: 700,
          zIndex: 11,
        }}
      >
        ↓
      </button>
    </div>
  );

  if (loading) {
    return (
      <Layout>
        <div className="loader-full">
          <div className="spinner" />
        </div>
      </Layout>
    );
  }

  if (!doc) return null;

  return (
    <Layout>
      <div
        className="page-header"
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 16,
        }}
      >
        <div>
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginBottom: 8, paddingLeft: 0 }}
            onClick={() => navigate('/')}
          >
            ← Back
          </button>

          <h1 className="page-title" style={{ fontSize: 22 }}>
            {doc.title}
          </h1>

          <div
            style={{
              display: 'flex',
              gap: 12,
              alignItems: 'center',
              marginTop: 6,
            }}
          >
            <span className={`badge badge-${doc.status}`}>{doc.status}</span>

            <span style={{ fontSize: 12, color: 'var(--text3)' }}>
              {doc.recipients?.filter((r) => r.status === 'signed').length || 0}
              /{doc.recipients?.length || 0} signed
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {doc.status !== 'completed' && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => setSendModal(true)}
            >
              {doc.status === 'draft' ? '✉ Send for Signing' : '↺ Resend'}
            </button>
          )}

          <button className="btn btn-secondary btn-sm" onClick={handleDownload}>
            ⬇ Download
          </button>
        </div>
      </div>

      <div style={{ padding: '0 40px', borderBottom: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', gap: 0 }}>
          {['overview', 'locations', 'activity'].map((t) => (
            <button
              key={t}
              className={`btn btn-ghost ${tab === t ? 'active' : ''}`}
              style={{
                borderRadius: 0,
                borderBottom:
                  tab === t
                    ? '2px solid var(--primary)'
                    : '2px solid transparent',
                color: tab === t ? 'var(--primary-light)' : 'var(--text2)',
                paddingBottom: 12,
              }}
              onClick={() => setTab(t)}
            >
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="page-body">
  
  {tab === 'overview' && (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gap: 24,
      alignItems: 'stretch',
    }}
  >
    {/* Recipients */}
    <div
      className="card"
      style={{
        minHeight: 340,
        height: '100%',
      }}
    >
      <h3 style={{ marginBottom: 20 }}>Recipients</h3>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {doc.recipients?.map((recipient, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px 0',
              borderBottom: '1px solid var(--border)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: 'rgba(99,102,241,0.15)',
                  color: 'var(--primary-light)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 700,
                  fontSize: 14,
                  flexShrink: 0,
                }}
              >
                {(recipient.name || recipient.email || 'U')
                  .charAt(0)
                  .toUpperCase()}
              </div>

              <div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 14,
                    color: 'var(--text)',
                  }}
                >
                  {recipient.name || recipient.email}
                </div>

                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text3)',
                  }}
                >
                  {recipient.email}
                </div>
              </div>
            </div>

            <span className={`badge badge-${recipient.status || 'pending'}`}>
              {(recipient.status || 'pending').toUpperCase()}
            </span>
          </div>
        ))}
      </div>
    </div>

    {/* Document Info */}
    <div
      className="card"
      style={{
        minHeight: 340,
        height: '100%',
      }}
    >
      <h3 style={{ marginBottom: 18 }}>Document Info</h3>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          fontSize: 14,
        }}
      >
        <div>
          <strong>Title:</strong>{' '}
          <span style={{ color: 'var(--text2)' }}>{doc.title}</span>
        </div>

        <div>
          <strong>Status:</strong>{' '}
          <span className={`badge badge-${doc.status}`}>
            {doc.status?.toUpperCase()}
          </span>
        </div>

        <div>
          <strong>Signature Fields:</strong>{' '}
          {locations.filter((l) => l.type === 'signature').length}
        </div>

        <div>
          <strong>Date & Time Fields:</strong>{' '}
          {locations.filter((l) => l.type === 'datetime').length}
        </div>

        <div>
          <strong>Recipients:</strong> {doc.recipients?.length || 0}
        </div>

        {doc.message && (
          <div
            style={{
              marginTop: 12,
              padding: '12px 14px',
              borderRadius: 10,
              background: 'rgba(15,23,42,0.35)',
              borderLeft: '3px solid var(--primary)',
              color: 'var(--text2)',
              fontStyle: 'italic',
              lineHeight: 1.45,
            }}
          >
            "{doc.message}"
          </div>
        )}

        <a
          href={previewUrl}
          target="_blank"
          rel="noreferrer"
          style={{
            marginTop: 8,
            color: 'var(--primary-light)',
            fontSize: 14,
            textDecoration: 'none',
          }}
        >
          📄 View original PDF ↗
        </a>
      </div>
    </div>
  </div>
)}

{tab === 'activity' && (
  <div className="card">
    <h3 style={{ marginBottom: 18 }}>Activity Timeline</h3>

    {activities.length === 0 ? (
      <p style={{ color: 'var(--text3)', fontSize: 14 }}>
        COMING SOOOOOOON ! 
      </p>
    ) : (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        {activities.map((activity, idx) => (
          <div
            key={idx}
            style={{
              paddingBottom: 14,
              borderBottom:
                idx !== activities.length - 1
                  ? '1px solid var(--border)'
                  : 'none',
            }}
          >
            <div
              style={{
                fontWeight: 600,
                marginBottom: 4,
                color: 'var(--text)',
              }}
            >
              {activity.action?.replaceAll('_', ' ')}
            </div>

            <div
              style={{
                color: 'var(--text2)',
                fontSize: 13,
                marginBottom: 4,
              }}
            >
              {activity.details}
            </div>

            <div
              style={{
                color: 'var(--text3)',
                fontSize: 12,
              }}
            >
              {activity.timestamp
                ? formatDistanceToNow(new Date(activity.timestamp), {
                    addSuffix: true,
                  })
                : ''}
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
)}

        {tab === 'locations' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '260px 1fr',
              gap: 20,
              alignItems: 'start',
            }}
          >
            <div className="card" style={{ position: 'sticky', top: 20 }}>
              <h3 style={{ marginBottom: 8 }}>Fields</h3>
              <p
                style={{
                  fontSize: 13,
                  color: 'var(--text2)',
                  lineHeight: 1.5,
                  marginBottom: 18,
                }}
              >
                Scroll to the required place, then add a field. The field will appear near your visible PDF area.
              </p>

              <div className="form-group" style={{ marginBottom: 14 }}>
                <label className="label">SELECT SIGNER</label>
                <select
                  className="input"
                  value={selectedRecipientIndex}
                  onChange={(e) => setSelectedRecipientIndex(Number(e.target.value))}
                >
                  {(doc.recipients || []).map((recipient, index) => (
                    <option key={recipient.email || index} value={index}>
                      {(recipient.name || recipient.email)} ({recipient.email})
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => addLocation('signature')} style={{ justifyContent: 'flex-start' }}>
                  ✍ Add Signature Field
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => addLocation('datetime')} style={{ justifyContent: 'flex-start' }}>
                  🕒 Add Date & Time Field
                </button>
                <button className="btn btn-primary btn-sm" onClick={saveLocations} disabled={savingLocs} style={{ marginTop: 8 }}>
                  {savingLocs ? 'Saving...' : '✓ Save Locations'}
                </button>
              </div>

              <div style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 8 }}>
                  Current Fields
                </div>
                {locations.length === 0 ? (
                  <p style={{ fontSize: 12, color: 'var(--text3)' }}>No fields added yet.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {locations.map((loc) => (
                      <div key={loc.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, background: 'var(--bg2)', border: '1px solid var(--border)', fontSize: 12 }}>
                        <span style={{ color: 'var(--text2)' }}>
                          {loc.type === 'datetime' ? '🕒' : '✍'} {loc.label}
        <br />
        <small style={{ fontSize: 9, opacity: 0.85 }}>
          {loc.recipientName || loc.recipientEmail || 'Unassigned'}
        </small>
                          <br />
                          <small style={{ color: 'var(--text3)' }}>Page {loc.page || 1}</small>
                          <br />
                          <small style={{ color: 'var(--primary-light)' }}>
                            {loc.recipientName || loc.recipientEmail || 'Unassigned'}
                          </small>
                        </span>
                        <button onClick={() => removeLocation(loc.id)} style={{ border: 'none', background: 'transparent', color: 'var(--danger)', cursor: 'pointer', fontSize: 16 }}>
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div>
              <div style={{ marginBottom: 16 }}>
                <h3 style={{ marginBottom: 4 }}>Signature Locations</h3>
                <p style={{ fontSize: 13, color: 'var(--text2)' }}>
                  Select a signer first, then add and adjust the required fields for that signer.
                </p>
              </div>

              <div ref={pdfContainerRef} className="pdf-overlay" style={{ position: 'relative', width: '100%', height: 700, background: '#fff', borderRadius: 12, overflowY: 'auto', overflowX: 'hidden', border: '1px solid var(--border)' }}>
                <div style={{ position: 'relative', width: '100%', background: '#f8fafc', padding: '12px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18 }}>
                  <Document
                    file={previewUrl}
                    loading={<div style={{ padding: 30, color: 'var(--text2)' }}>Loading PDF...</div>}
                    onLoadSuccess={({ numPages }) => {
                      setPdfPageCount(numPages || 1);
                      setTimeout(updatePdfWidth, 0);
                    }}
                    onLoadError={(err) => {
                      console.error('PDF load failed:', err);
                      toast.error('Failed to load PDF preview');
                    }}
                  >
                    {Array.from({ length: pdfPageCount }, (_, index) => {
                      const pageNumber = index + 1;
                      return (
                        <div key={pageNumber} ref={(el) => { pdfPageRefs.current[pageNumber] = el; }} style={{ position: 'relative', width: pdfWidth, background: '#fff', boxShadow: '0 8px 24px rgba(15,23,42,0.18)' }}>
                          <Page pageNumber={pageNumber} width={pdfWidth} renderAnnotationLayer={false} renderTextLayer={false} />
                          {locations.filter((loc) => Number(loc.page || 1) === pageNumber).map(renderLocationMarker)}
                        </div>
                      );
                    })}
                  </Document>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

{sendModal && (
  <div
    style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(0,0,0,0.7)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 100,
    }}
  >
    <div className="card" style={{ width: 500, maxWidth: '90vw' }}>
      <h3 style={{ marginBottom: 6 }}>
        {doc.status === 'draft' ? 'Send for Signing' : 'Resend Document'}
      </h3>

      <p style={{ color: 'var(--text2)', fontSize: 13, marginBottom: 20 }}>
        Sending to: {doc.recipients?.map((r) => r.email).join(', ')}
      </p>

      <div className="form-group">
        <label className="label">Message (optional)</label>

        <textarea
          className="input"
          rows={3}
          value={sendMessage}
          onChange={(e) => setSendMessage(e.target.value)}
          placeholder="Add a personal message for the recipients..."
        />
      </div>

      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
        <button
          className="btn btn-ghost"
          onClick={() => setSendModal(false)}
        >
          Cancel
        </button>

        <button
          className="btn btn-primary"
          onClick={handleSend}
          disabled={sending}
        >
          {sending
            ? 'Sending...'
            : `✉ Send to ${doc.recipients?.length || 0} recipient(s)`}
        </button>
      </div>
    </div>
  </div>
)}

    </Layout>
  );
}