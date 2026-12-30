import type { CartItem } from '../types';
import { ShoppingBag } from 'lucide-react';

export function CartSummary({
  cart,
  total,
  rawSubtotal,
  discountAmount = 0,
  discountApplied = false,
}: {
  cart: CartItem[];
  total: number;
  rawSubtotal?: number;
  discountAmount?: number;
  discountApplied?: boolean;
}) {
  const computedRaw =
    rawSubtotal ?? cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const effectiveDiscount = discountApplied ? discountAmount || Math.max(0, computedRaw - total) : 0;

  return (
    <div className="bg-white border border-sky-200 rounded-2xl p-4 shadow-sm w-72">
      <div className="flex items-center space-x-2 mb-3 pb-3 border-b border-sky-50">
        <div className="bg-sky-100 p-1.5 rounded-full">
          <ShoppingBag className="w-4 h-4 text-sky-600" />
        </div>
        <span className="font-semibold text-neutral-ink text-sm">Cart Updated</span>
      </div>

      <div className="space-y-2 mb-4">
        {cart.map((item) => (
          <div key={item.productId} className="flex justify-between text-sm">
            <span className="text-slate-600 truncate pr-2">
              {item.quantity}x {item.name}
            </span>
            <span className="font-medium text-neutral-ink">
              ₹{(item.price * item.quantity).toLocaleString('en-IN')}
            </span>
          </div>
        ))}
      </div>

      <div className="space-y-1.5 pt-3 border-t border-sky-50">
        {effectiveDiscount > 0 && (
          <>
            <div className="flex justify-between items-center text-xs text-slate-500">
              <span>Subtotal</span>
              <span>₹{computedRaw.toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between items-center text-xs text-emerald-600 font-medium">
              <span>Bundle Discount (10% off 3+ items)</span>
              <span>-₹{effectiveDiscount.toLocaleString('en-IN')}</span>
            </div>
          </>
        )}
        <div className="flex justify-between items-center">
          <span className="font-semibold text-neutral-ink text-sm">Total</span>
          <span className="font-bold text-lg text-neutral-ink">₹{total.toLocaleString('en-IN')}</span>
        </div>
      </div>
    </div>
  );
}
