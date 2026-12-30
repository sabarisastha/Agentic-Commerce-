import { useState, useCallback, useEffect, useRef } from 'react';
import { API_BASE_URL } from '../config';
import type { Message, AgentEvent } from '../types';

const SESSION_KEY = 'nexus_session_id';
const TOKEN_KEY = 'nexus_session_token';

const INTERNAL_PROMPTS = [
  'User has approved the payment authorization.',
  'User has denied the payment authorization.',
  'The payment for order ',
];

function isInternalSystemPrompt(content: string): boolean {
  return INTERNAL_PROMPTS.some((prefix) => content.startsWith(prefix));
}

export function useChatSimulation() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [agentEvents, setAgentEvents] = useState<AgentEvent[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [orderRefreshTrigger, setOrderRefreshTrigger] = useState(0);
  const [sessionId, setSessionId] = useState<string>(() => localStorage.getItem(SESSION_KEY) || '');
  const [sessionToken, setSessionToken] = useState<string>(() => localStorage.getItem(TOKEN_KEY) || '');

  const sessionIdRef = useRef(sessionId);
  const sessionTokenRef = useRef(sessionToken);
  sessionIdRef.current = sessionId;
  sessionTokenRef.current = sessionToken;

  // On mount: initialize server-issued session + token and restore chat history
  useEffect(() => {
    const init = async () => {
      try {
        const storedId = localStorage.getItem(SESSION_KEY);
        const storedToken = localStorage.getItem(TOKEN_KEY);

        const initRes = await fetch(`${API_BASE_URL}/session/init`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: storedId, sessionToken: storedToken }),
        });

        if (!initRes.ok) {
          throw new Error('Failed to initialize session');
        }

        const { sessionId: activeId, sessionToken: activeToken } = await initRes.json();
        localStorage.setItem(SESSION_KEY, activeId);
        localStorage.setItem(TOKEN_KEY, activeToken);
        setSessionId(activeId);
        setSessionToken(activeToken);

        const histRes = await fetch(`${API_BASE_URL}/session/${activeId}/history`, {
          headers: { 'x-session-token': activeToken },
        });

        if (histRes.ok) {
          const data = await histRes.json();
          if (data.hasHistory && Array.isArray(data.messages)) {
            const restored: Message[] = [];
            for (const row of data.messages) {
              if ((row.role === 'user' || row.role === 'assistant') && typeof row.content === 'string' && row.content.trim()) {
                if (row.role === 'user' && isInternalSystemPrompt(row.content)) {
                  continue;
                }
                restored.push({
                  id: `hist_${row.id}`,
                  role: row.role === 'user' ? 'user' : 'agent',
                  type: 'text',
                  content: row.content,
                });
              }
            }

            if (data.pendingAuth) {
              restored.push({
                id: `pending_auth_${Date.now()}`,
                role: 'agent',
                type: 'auth_request',
                authStatus: 'pending',
                cart: data.pendingAuth.items,
                total: data.pendingAuth.total,
                approvalToken: data.pendingAuth.approvalToken,
              });
            }

            if (restored.length > 0) {
              setMessages(restored);
              return;
            }
          }
        }
      } catch (_) {
        // Fallback welcome message if backend is temporarily unreachable
      }

      setMessages([
        { id: 'm0', role: 'agent', type: 'text', content: 'Hi! I am your AI Commerce Assistant. How can I help you shop today?' },
      ]);
    };

    init();
  }, []);

  // SSE connection for live events
  useEffect(() => {
    if (!sessionId || !sessionToken) return;

    const eventSource = new EventSource(
      `${API_BASE_URL}/chat/stream/${sessionId}?token=${encodeURIComponent(sessionToken)}`
    );

    eventSource.onmessage = (event) => {
      const data = JSON.parse(event.data);

      if (data.type === 'status') {
        setAgentEvents((prev) => {
          const existing = prev.findIndex((e) => e.toolName === data.label && e.status === 'active');
          if (existing !== -1) {
            const updated = [...prev];
            updated[existing] = { ...updated[existing], status: data.done ? 'done' : 'active' };
            return updated;
          }
          return [
            ...prev,
            {
              id: Date.now().toString() + Math.random().toString(36).slice(2),
              toolName: data.label || 'Processing...',
              status: data.done ? 'done' : 'active',
              timestamp: Date.now(),
            },
          ];
        });
        return;
      }

      if (data.type === 'tool_event') {
        setAgentEvents((prev) => {
          const existing = prev.findIndex((e) => e.id === data.id);
          if (existing !== -1) {
            const updated = [...prev];
            updated[existing] = {
              ...updated[existing],
              status: data.status,
              output: data.output || updated[existing].output,
            };
            return updated;
          }
          return [
            ...prev,
            {
              id: data.id,
              toolName: data.toolName,
              status: data.status,
              input: data.input,
              output: data.output,
              timestamp: Date.now(),
            },
          ];
        });
        return;
      }

      if (data.type === 'metrics') {
        window.dispatchEvent(new CustomEvent('agent_metrics', { detail: data }));
        return;
      }

      if (data.type === 'trust_boundary') {
        setAgentEvents((prev) => [
          ...prev,
          {
            id: Date.now().toString() + Math.random().toString(36).slice(2),
            toolName: data.toolName ? `🛡 Blocked: ${data.toolName}` : '🛡 Trust Boundary Enforced',
            status: 'error',
            output: {
              trust_boundary_enforced: true,
              label: data.label,
              reason: data.reason,
            },
            timestamp: Date.now(),
          },
        ]);
        return;
      }

      const newMsgId = Date.now().toString() + Math.random().toString(36).slice(2);

      setMessages((prev) => {
        if (data.type === 'text') {
          setIsTyping(false);
          return [...prev, { id: newMsgId, role: 'agent', type: 'text', content: data.text } as Message];
        }
        if (data.type === 'products') {
          const mapped = (data.products || []).map((p: Record<string, unknown>) => ({
            ...p,
            image:
              (p.image_url as string) ||
              (p.image as string) ||
              'https://images.unsplash.com/photo-1496181133206-80ce9b88a853?w=400&h=400&fit=crop',
            specs: (p.tags as string[]) || (p.specs as string[]) || [],
          }));
          return [...prev, { id: newMsgId, role: 'agent', type: 'products', products: mapped } as Message];
        }
        if (data.type === 'cart_summary') {
          return [
            ...prev,
            {
              id: newMsgId,
              role: 'agent',
              type: 'cart_summary',
              cart: data.cart,
              total: data.total,
              rawSubtotal: data.rawSubtotal,
              discountAmount: data.discountAmount,
              discountApplied: data.discountApplied,
            } as Message,
          ];
        }
        if (data.type === 'auth_request') {
          if (data.status === 'approved' || data.status === 'cancelled') {
            return prev.map((m) => (m.type === 'auth_request' ? { ...m, authStatus: data.status } : m));
          }
          setIsTyping(false);
          return [
            ...prev,
            {
              id: newMsgId,
              role: 'agent',
              type: 'auth_request',
              authStatus: 'pending',
              cart: data.items,
              total: data.total,
              approvalToken: data.approvalToken,
            } as Message,
          ];
        }
        if (data.type === 'payment_result') {
          setIsTyping(false);
          setOrderRefreshTrigger((p) => p + 1);

          let paymentStatus: 'success' | 'failure' | 'pending_capture' = 'failure';
          if (data.order?.status === 'PAYMENT_CAPTURED') paymentStatus = 'success';
          else if (data.order?.status === 'created') paymentStatus = 'pending_capture';

          return [
            ...prev,
            {
              id: newMsgId,
              role: 'agent',
              type: 'payment_result',
              paymentStatus,
              paymentAmount: data.order?.amount,
              orderRef: data.order?.order_id || data.order?.razorpay_order_id,
              paymentReason: data.order?.reason || data.order?.note,
            } as Message,
          ];
        }
        return prev;
      });
    };

    eventSource.onerror = () => {
      setIsTyping(false);
    };
    return () => eventSource.close();
  }, [sessionId, sessionToken]);

  const handleAction = useCallback(
    async (actionType: string, payload?: { messageId?: string; approvalToken?: string; [key: string]: unknown }) => {
      const headers = {
        'Content-Type': 'application/json',
        'x-session-token': sessionTokenRef.current,
      };

      if (actionType === 'approve_auth') {
        setIsTyping(true);
        setAgentEvents([]);
        try {
          await fetch(`${API_BASE_URL}/session/${sessionIdRef.current}/authorize`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ approved: true, approval_token: payload?.approvalToken }),
          });
        } catch (e) {
          console.error(e);
          setIsTyping(false);
        }
      }

      if (actionType === 'cancel_auth') {
        setMessages((prev) =>
          prev.map((m) => (m.id === payload?.messageId ? { ...m, authStatus: 'cancelled' as const } : m))
        );
        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: 'agent',
            type: 'text',
            content: 'Payment cancelled. Your cart is still saved — let me know if you want to make any changes.',
          } as Message,
        ]);
        try {
          await fetch(`${API_BASE_URL}/session/${sessionIdRef.current}/authorize`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ approved: false }),
          });
        } catch (_) {
          /* ignore */
        }
      }

      if (actionType === 'verify_payment' && payload) {
        setIsTyping(true);
        try {
          await fetch(`${API_BASE_URL}/session/${sessionIdRef.current}/verify-payment`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
          });
        } catch (e) {
          console.error('Payment verification failed', e);
          setIsTyping(false);
        }
      }

      if (actionType === 'payment_failed' && payload) {
        try {
          await fetch(`${API_BASE_URL}/session/${sessionIdRef.current}/payment-failed`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
          });
        } catch (e) {
          console.error('Failed recording payment failure', e);
        }
      }
    },
    []
  );

  const sendMessage = useCallback(async (text: string) => {
    setMessages((prev) => [
      ...prev,
      { id: Date.now().toString(), role: 'user', type: 'text', content: text } as Message,
    ]);
    setIsTyping(true);
    setAgentEvents([]);

    try {
      await fetch(`${API_BASE_URL}/chat/message/${sessionIdRef.current}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-session-token': sessionTokenRef.current,
        },
        body: JSON.stringify({ message: text }),
      });
    } catch (e) {
      console.error(e);
      setIsTyping(false);
    }
  }, []);

  return {
    messages,
    agentEvents,
    isTyping,
    sendMessage,
    handleAction,
    sessionId,
    sessionToken,
    orderRefreshTrigger,
    mockScriptOptions: [
      'Show me a gaming laptop',
      'Show me noise cancelling headphones',
      'Add it to my cart',
      'I am ready to checkout',
    ],
  };
}
