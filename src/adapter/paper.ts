import { PAPER_CHANNELS, subscribeChannel } from "../services/paper/bus.ts";
import * as engine from "../services/paper/engine.ts";
import type { Order, PlaceOrderInput, Position } from "../services/schemas.ts";
import type {
  OrderModification,
  PositionModification,
  StorageDriver,
  TradingEvent,
  TradingGateway,
  Unsubscribe,
} from "./types.ts";

/**
 * The in-browser paper-trading backend, expressed through the public
 * adapter contract.
 *
 * It is the paper engine from `services/paper/`: simulated orders,
 * positions and accounts marked to market on live ticks, plus the
 * localStorage driver drawings, templates and journal entries persist
 * through. The live adapter composes this with live market data; the
 * demo market-data backend that used to sit next to it is gone.
 */

// The paper layer publishes on an internal bus using the legacy event shapes;
// these translate them to the public event types.
type LegacyPositionEvent = {
  eventType: string;
  accountId: string;
  positionId: string;
  _entity?: Position;
  unrealizedPnl?: number;
  quantity?: number;
  averagePrice?: number;
};

type LegacyOrderEvent = {
  eventType: string;
  accountId: string;
  orderId: string;
  _entity?: Order;
};

type LegacyAccountEvent = {
  eventType: string;
  accountId: string;
  equity?: number;
  balance?: number;
  freeMargin?: number;
  marginUsed?: number;
};

const POSITION_EVENTS: Record<string, TradingEvent["type"]> = {
  PositionOpened: "position.opened",
  PositionUpdated: "position.updated",
  PositionClosed: "position.closed",
};

const ORDER_EVENTS: Record<string, TradingEvent["type"]> = {
  OrderPlaced: "order.placed",
  OrderFilled: "order.filled",
  OrderCanceled: "order.canceled",
  OrderRejected: "order.rejected",
  OrderModified: "order.placed",
};

export function createPaperTrading(): { trading: TradingGateway; storage: StorageDriver } {
  return {
    trading: {
      getAccounts: () => Promise.resolve(engine.getAccounts()),
      getPositions: () => Promise.resolve(engine.getPositions()),
      getOrders: (_accountId: string, status?: string) => {
        const all = engine.getOrders();
        return Promise.resolve(status ? all.filter((o) => o.status === status) : all);
      },
      getClosedPositions: (_accountId: string, page = 1) => {
        const rows = engine.getClosedPositions();
        const pageSize = 50;
        const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
        const start = (safePage - 1) * pageSize;
        return Promise.resolve({
          data: rows.slice(start, start + pageSize),
          total: rows.length,
          page: safePage,
          pageSize,
          totalPages: Math.max(1, Math.ceil(rows.length / pageSize)),
        });
      },

      // The engine throws EngineError with a trader-readable message. These are
      // `async` so that surfaces as a rejected promise: the contract says every
      // method returns one, and a synchronous throw would skip a caller's
      // `.catch()` entirely.
      placeOrder: async (input: PlaceOrderInput) =>
        engine.placeOrder(input as engine.PlaceOrderArgs),
      modifyOrder: async (orderId: string, modification: OrderModification) =>
        engine.modifyOrder(orderId, modification),
      cancelOrder: async (orderId: string) => {
        engine.cancelOrder(orderId);
      },
      cancelAllOrders: async () => {
        engine.cancelAllOrders();
      },
      closePosition: async (positionId: string, quantity?: number) => {
        engine.closePosition(positionId, quantity);
      },
      closeAllPositions: async () => {
        engine.closeAllPositions();
      },
      modifyPosition: async (positionId: string, modification: PositionModification) =>
        engine.modifyPosition(positionId, modification),

      subscribe: (handler: (event: TradingEvent) => void): Unsubscribe => {
        const unsubPositions = subscribeChannel(PAPER_CHANNELS.positions, (raw) => {
          const event = raw as LegacyPositionEvent;
          const type = POSITION_EVENTS[event.eventType];
          if (!type) return;
          handler({
            type,
            accountId: event.accountId,
            positionId: event.positionId,
            entity: event._entity,
            unrealizedPnl: event.unrealizedPnl,
            quantity: event.quantity,
            averagePrice: event.averagePrice,
          } as TradingEvent);
        });

        const unsubOrders = subscribeChannel(PAPER_CHANNELS.orders, (raw) => {
          const event = raw as LegacyOrderEvent;
          const type = ORDER_EVENTS[event.eventType];
          if (!type) return;
          handler({
            type,
            accountId: event.accountId,
            orderId: event.orderId,
            entity: event._entity,
          } as TradingEvent);
        });

        const unsubAccount = subscribeChannel(PAPER_CHANNELS.account, (raw) => {
          const event = raw as LegacyAccountEvent;
          if (event.eventType !== "EquityUpdated") return;
          handler({
            type: "account.updated",
            accountId: event.accountId,
            equity: event.equity,
            balance: event.balance,
            freeMargin: event.freeMargin,
            marginUsed: event.marginUsed,
          });
        });

        return () => {
          unsubPositions();
          unsubOrders();
          unsubAccount();
        };
      },
    },

    // Drawings, templates and journal entries persist to this device. Swap in
    // your own driver to keep them with the user's account instead.
    storage: {
      // The drawing facade distinguishes absence from denied or failed
      // reads. Do not collapse those errors into an empty workspace.
      get: (key: string) => window.localStorage.getItem(key),
      set: (key: string, value: string) => window.localStorage.setItem(key, value),
      remove: (key: string) => window.localStorage.removeItem(key),
    },
  };
}
