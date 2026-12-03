import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Layout } from './components/Layout';
import { ScreenErrorBoundary } from './components/ScreenErrorBoundary';
import { AppErrorBoundary, RouteCrumbs } from './components/AppErrorBoundary';
import { HomePage } from './pages/HomePage';

const CartPage = lazy(() => import('./pages/CartPage'));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage'));
const OrderPage = lazy(() => import('./pages/OrderPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const MyOrdersPage = lazy(() => import('./pages/MyOrdersPage'));
const TermsPage = lazy(() => import('./pages/legal/TermsPage'));
const PrivacyPage = lazy(() => import('./pages/legal/PrivacyPage'));
const AccessibilityPage = lazy(() => import('./pages/legal/AccessibilityPage'));
const ScreenPage = lazy(() => import('./pages/screen/ScreenPage'));

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <RouteCrumbs />
        <AppErrorBoundary>
        <Suspense fallback={<p className="page-loading">טוען…</p>}>
          <Routes>
            <Route path="screen" element={<ScreenErrorBoundary><ScreenPage /></ScreenErrorBoundary>} />
            <Route element={<Layout />}>
              <Route index element={<HomePage />} />
              <Route path="cart" element={<CartPage />} />
              <Route path="checkout" element={<CheckoutPage />} />
              <Route path="order/:orderId" element={<OrderPage />} />
              <Route path="my-orders" element={<MyOrdersPage />} />
              <Route path="terms" element={<TermsPage />} />
              <Route path="privacy" element={<PrivacyPage />} />
              <Route path="accessibility" element={<AccessibilityPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </Suspense>
        </AppErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
