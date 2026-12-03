import type { CustomerInfo, PurchasesPackage } from 'react-native-purchases';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { PaywallSheet } from '@/components/paywall-sheet';
import { trialOf, type Trial } from '@/utils/trial';

/** What the paywall was opened for; it picks the headline the user sees. */
export type ProFeature = 'voice' | 'reminders' | 'widgets' | 'themes' | 'general';

/**
 * While true every feature is unlocked for everyone and the paywall never shows. The app is freemium:
 * the free plan keeps working forever, Pro (a store free trial of 14 days set up in App Store Connect /
 * Google Play, then a monthly subscription) unlocks the rest.
 */
export const ALL_FEATURES_FREE = false;

/** Reminders per task on the free plan. */
export const FREE_REMINDERS = 1;

/** The entitlement id set up in the RevenueCat dashboard; the free trial and the paid plans all unlock it. */
const ENTITLEMENT = 'taskhub_pro';

// Must be referenced literally as process.env.EXPO_PUBLIC_* so Expo inlines them.
const API_KEY = Platform.select({
  ios: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
  android: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
});

type PurchasesModule = typeof import('react-native-purchases').default;

/**
 * react-native-purchases is native-only and needs a key; on web, or before the key is set, the
 * store is simply unavailable and the app runs on the free plan.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
function loadPurchases(): PurchasesModule | null {
  if (Platform.OS === 'web' || !API_KEY) return null;
  try {
    return require('react-native-purchases').default as PurchasesModule;
  } catch {
    return null;
  }
}
/* eslint-enable @typescript-eslint/no-require-imports */

export type PurchaseOutcome = 'purchased' | 'cancelled' | 'failed';

type ProContextValue = {
  /** True during the free trial and for paying users. */
  isPro: boolean;
  /** The free trial that is running right now (null for paying users and the free plan). */
  trial: Trial | null;
  /** False until the first answer from the store, so Pro features don't flash locked at launch. */
  ready: boolean;
  /** Ties purchases to the signed-in account (null on sign-out), so the subscription follows it across devices. */
  identify: (userId: string | null) => void;
  /** The signed-in account is on the server's whitelist: Pro for free, no subscription needed. */
  setWhitelisted: (whitelisted: boolean) => void;
  /** The store is connected (a key is set and the native module is there). */
  storeAvailable: boolean;
  packages: PurchasesPackage[];
  /** Why the plans could not be loaded (null while loading or when they loaded fine); shown so a misconfigured store is visible. */
  packagesError: string | null;
  loadPackages: () => void;
  openPaywall: (feature?: ProFeature) => void;
  closePaywall: () => void;
  paywallFeature: ProFeature | null;
  purchase: (pkg: PurchasesPackage) => Promise<PurchaseOutcome>;
  restore: () => Promise<boolean>;
  /** Development builds without a store key only: flip Pro on and off to test both states. */
  devToggle: (() => void) | null;
};

const ProContext = createContext<ProContextValue | null>(null);

let configured = false;
const purchases = loadPurchases();

export function ProProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<CustomerInfo | null>(null);
  const [ready, setReady] = useState(!purchases);
  const [packages, setPackages] = useState<PurchasesPackage[]>([]);
  const [packagesError, setPackagesError] = useState<string | null>(null);
  const [paywallFeature, setPaywallFeature] = useState<ProFeature | null>(null);
  const [devPro, setDevPro] = useState(false);
  const [whitelisted, setWhitelisted] = useState(false);

  useEffect(() => {
    if (!purchases || !API_KEY) return;
    if (!configured) {
      purchases.configure({ apiKey: API_KEY });
      configured = true;
    }
    const onUpdate = (next: CustomerInfo) => setInfo(next);
    purchases.addCustomerInfoUpdateListener(onUpdate);
    purchases
      .getCustomerInfo()
      .then(setInfo)
      .catch(() => {})
      .finally(() => setReady(true));
    return () => {
      purchases.removeCustomerInfoUpdateListener(onUpdate);
    };
  }, []);

  // Prices are only needed where plans are shown (the paywall and the subscription page).
  const loadPackages = useCallback(() => {
    if (!purchases) return;
    purchases
      .getOfferings()
      .then((offerings) => {
        const list = offerings.current?.availablePackages ?? [];
        setPackages(list);
        setPackagesError(
          list.length > 0
            ? null
            : offerings.current
              ? 'The current offering has no packages'
              : 'No current offering is set in RevenueCat',
        );
      })
      .catch((e: unknown) => {
        setPackages([]);
        setPackagesError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const purchase = useCallback(
    async (pkg: PurchasesPackage): Promise<PurchaseOutcome> => {
      if (!purchases) return 'failed';
      try {
        const result = await purchases.purchasePackage(pkg);
        setInfo(result.customerInfo);
        return result.customerInfo.entitlements.active[ENTITLEMENT] ? 'purchased' : 'failed';
      } catch (e) {
        return (e as { userCancelled?: boolean }).userCancelled ? 'cancelled' : 'failed';
      }
    },
    [],
  );

  const restore = useCallback(async () => {
    if (!purchases) return false;
    try {
      const restored = await purchases.restorePurchases();
      setInfo(restored);
      return !!restored.entitlements.active[ENTITLEMENT];
    } catch {
      return false;
    }
  }, []);

  const identify = useCallback((userId: string | null) => {
    if (!purchases) return;
    if (userId) {
      purchases
        .logIn(userId)
        .then(({ customerInfo }) => setInfo(customerInfo))
        .catch(() => {});
    } else {
      // Throws when already anonymous, which is the state we want anyway.
      purchases
        .logOut()
        .then(setInfo)
        .catch(() => setInfo(null));
    }
  }, []);

  const openPaywall = useCallback((feature: ProFeature = 'general') => setPaywallFeature(feature), []);
  const closePaywall = useCallback(() => setPaywallFeature(null), []);

  const isPro = ALL_FEATURES_FREE || whitelisted || !!info?.entitlements.active[ENTITLEMENT] || devPro;
  // Keyed on the timestamp, so the value only changes when the trial itself does.
  const trialEndsAt = trialOf(info?.entitlements.active[ENTITLEMENT])?.endsAt.getTime() ?? null;
  const trialWillRenew = info?.entitlements.active[ENTITLEMENT]?.willRenew ?? false;
  const trial = useMemo<Trial | null>(
    () => (trialEndsAt === null ? null : { endsAt: new Date(trialEndsAt), willRenew: trialWillRenew }),
    [trialEndsAt, trialWillRenew],
  );
  const toggleDev = useCallback(() => setDevPro((value) => !value), []);
  const devToggle = __DEV__ && !purchases ? toggleDev : null;

  const value = useMemo<ProContextValue>(
    () => ({
      isPro,
      trial,
      ready,
      identify,
      setWhitelisted,
      storeAvailable: !!purchases,
      packages,
      packagesError,
      loadPackages,
      openPaywall,
      closePaywall,
      paywallFeature,
      purchase,
      restore,
      devToggle,
    }),
    [isPro, trial, ready, identify, setWhitelisted, packages, packagesError, loadPackages, openPaywall, closePaywall, paywallFeature, purchase, restore, devToggle],
  );

  return (
    <ProContext.Provider value={value}>
      {children}
      <PaywallSheet />
    </ProContext.Provider>
  );
}

export function usePro() {
  const context = useContext(ProContext);
  if (!context) throw new Error('usePro must be used within a ProProvider');
  return context;
}
