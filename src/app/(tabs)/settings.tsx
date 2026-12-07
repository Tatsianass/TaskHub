import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, Switch, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DeleteAccountSheet } from '@/components/delete-account-sheet';
import { DropdownField } from '@/components/dropdown-field';
import { GlassPanel } from '@/components/glass-panel';
import { InfoButton } from '@/components/info-button';
import { LegalLinks } from '@/components/legal-links';
import { PrimaryButton } from '@/components/primary-button';
import { TextField } from '@/components/text-field';
import { TimePickerSheet } from '@/components/time-picker-sheet';
import { ThemedText } from '@/components/themed-text';
import { QUADRANTS } from '@/constants/quadrants';
import { MANAGE_SUBSCRIPTIONS_URL } from '@/constants/store';
import { MaxContentWidth, PRO_THEMES, Spacing, type ThemeMode } from '@/constants/theme';
import { useAuth } from '@/context/auth-context';
import { useBirthdaysContext } from '@/context/birthdays-context';
import { useEscalationSettings } from '@/context/escalation-context';
import { useNotificationsSettings } from '@/context/notifications-context';
import { useLocale } from '@/context/locale-context';
import { ALL_FEATURES_FREE, usePro } from '@/context/pro-context';
import { useTasksContext } from '@/context/tasks-context';
import { useThemeMode } from '@/context/theme-mode-context';
import { useTheme } from '@/hooks/use-theme';
import { LOCALES } from '@/i18n/translations';

const ESCALATION_PRESETS: { key: string; days: number | null }[] = [
  { key: 'off', days: null },
  { key: '1', days: 1 },
  { key: '3', days: 3 },
  { key: '7', days: 7 },
  { key: '14', days: 14 },
];

const quadrant = (id: string) => QUADRANTS.find((q) => q.id === id)!;

/** The moves deadline escalation makes, matching URGENT_COUNTERPART in utils/priority. */
const ESCALATION_MOVES = [
  [quadrant('not-urgent-important'), quadrant('urgent-important')],
  [quadrant('not-urgent-not-important'), quadrant('urgent-not-important')],
] as const;

export default function SettingsScreen() {
  const router = useRouter();
  const { user, logout, deleteAccount, isLocal } = useAuth();
  const { pendingWrites: taskWrites } = useTasksContext();
  const { pendingWrites: birthdayWrites } = useBirthdaysContext();
  const { t, locale, setLocale } = useLocale();
  const { mode, setMode } = useThemeMode();
  const { isPro, openPaywall } = usePro();
  const { escalationDays, setEscalationDays } = useEscalationSettings();
  const { notificationsEnabled, setNotificationsEnabled, morningTime, setMorningTime, overdueNudges, setOverdueNudges, morningDigest, setMorningDigest } =
    useNotificationsSettings();
  const [morningOpen, setMorningOpen] = useState(false);
  const [passwordSheetOpen, setPasswordSheetOpen] = useState(false);
  const [notificationsDenied, setNotificationsDenied] = useState(false);
  const theme = useTheme();

  const isCustomEscalation = escalationDays !== null && !ESCALATION_PRESETS.some((p) => p.days === escalationDays);
  const [customInputForced, setCustomInputForced] = useState(false);
  // What the user is typing; null means "show the saved value" (which also covers the persisted
  // value finishing loading after mount).
  const [customEscalationDraft, setCustomEscalationDraft] = useState<string | null>(null);
  const showCustomEscalation = isCustomEscalation || customInputForced;
  const customEscalationText = customEscalationDraft ?? (isCustomEscalation ? String(escalationDays) : '');

  if (!user) return <Redirect href="/login" />;

  const handleNotificationsToggle = async (enabled: boolean) => {
    setNotificationsDenied(!(await setNotificationsEnabled(enabled)));
  };

  const notify = (message: string) => Alert.alert(message);

  const handleLogout = () => {
    // Changes made offline that the server hasn't confirmed are dropped on sign-out: say so.
    const unsent = taskWrites + birthdayWrites;
    const message = unsent > 0 ? `${t('settings.logoutMessage')}\n\n${t('settings.logoutPending')}` : t('settings.logoutMessage');
    Alert.alert(t('settings.logoutTitle'), message, [
      { text: t('completed.cancel'), style: 'cancel' },
      {
        text: t('settings.logout'),
        style: 'destructive',
        onPress: async () => {
          await logout();
          router.replace('/login');
        },
      },
    ]);
  };

  const handleDeleteAccount = () => {
    // The store subscription is not tied to our account: deleting the account leaves it billing.
    const message = isPro
      ? `${t('settings.deleteAccountMessage')}\n\n${t('settings.deleteAccountSubscription')}`
      : t('settings.deleteAccountMessage');
    Alert.alert(t('settings.deleteAccountTitle'), message, [
      { text: t('completed.cancel'), style: 'cancel' },
      ...(isPro ? [{ text: t('pro.manage'), onPress: () => void Linking.openURL(MANAGE_SUBSCRIPTIONS_URL) }] : []),
      {
        text: t('settings.deleteAccount'),
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteAccount();
            router.replace('/login');
          } catch (e) {
            if (e instanceof Error && e.message === 'APPLE_CANCELED') return;
            // An email account has to confirm with its password first.
            if (e instanceof Error && e.message === 'PASSWORD_REQUIRED') {
              setPasswordSheetOpen(true);
              return;
            }
            const code = e instanceof Error && 'code' in e ? String((e as { code: unknown }).code) : '';
            notify(t(code === 'SERVER_UNREACHABLE' ? 'errors.SERVER_UNREACHABLE' : 'settings.deleteAccountFailed'));
          }
        },
      },
    ]);
  };

  const confirmDeleteWithPassword = async (password: string) => {
    await deleteAccount(password);
    setPasswordSheetOpen(false);
    router.replace('/login');
  };

  const handleCustomEscalationChange = (text: string) => {
    const digits = text.replace(/[^0-9]/g, '').slice(0, 3);
    setCustomEscalationDraft(digits);
    const parsed = Number(digits);
    if (digits && parsed > 0) setEscalationDays(parsed);
  };

  const escalationDropdownKey = showCustomEscalation
    ? 'custom'
    : (ESCALATION_PRESETS.find((p) => p.days === escalationDays)?.key ?? 'off');

  const escalationDropdownOptions = [
    ...ESCALATION_PRESETS.map((p) => ({
      value: p.key,
      label: p.days === null ? t('settings.escalationOff') : t('settings.escalationDays', { n: p.days }),
    })),
    { value: 'custom', label: t('settings.escalationCustom') },
  ];

  const handleEscalationSelect = (key: string) => {
    if (key === 'custom') {
      setCustomInputForced(true);
      return;
    }
    setCustomInputForced(false);
    setCustomEscalationDraft(null);
    const preset = ESCALATION_PRESETS.find((p) => p.key === key);
    setEscalationDays(preset ? preset.days : null);
  };

  const themeOptions: { value: ThemeMode; label: string }[] = [
    { value: 'dark', label: t('settings.themeDark') },
    { value: 'light', label: t('settings.themeLight') },
    { value: 'coral', label: t('settings.themeCoral') },
    { value: 'emerald', label: t('settings.themeEmerald') },
  ];

  return (
    <>
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <View style={styles.inner}>
        <ThemedText type="subtitle" style={styles.title}>
          {t('settings.title')}
        </ThemedText>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {!isLocal && (
            <GlassPanel contentStyle={styles.card}>
              <ThemedText type="small" themeColor="textSecondary">
                {t('settings.account')}
              </ThemedText>
              <ThemedText type="smallBold">
                {user.email.endsWith('@apple.invalid')
                  ? t('settings.appleAccount')
                  : user.email.endsWith('@privaterelay.appleid.com')
                    ? `${t('settings.appleHiddenEmail')}: ${user.email}`
                    : user.email}
              </ThemedText>
            </GlassPanel>
          )}

          {!ALL_FEATURES_FREE && (
            <Pressable onPress={() => router.push('/subscription')} accessibilityRole="button">
              <GlassPanel contentStyle={styles.card}>
                <ThemedText type="smallBold">{t('pro.title')} ›</ThemedText>
                <ThemedText type="small" themeColor={isPro ? 'primary' : 'textSecondary'}>
                  {isPro ? t('pro.settingsActive') : t('pro.settingsGetHint')}
                </ThemedText>
              </GlassPanel>
            </Pressable>
          )}

          <View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
              {t('settings.theme')}
            </ThemedText>
            <View style={styles.chipRow}>
              {themeOptions.map((option) => (
                <Pressable
                  key={option.value}
                  onPress={() => (PRO_THEMES.includes(option.value) && !isPro ? openPaywall('themes') : setMode(option.value))}
                  style={styles.chipWrapper}>
                  <GlassPanel
                    contentStyle={styles.chipContent}
                    tintColor={mode === option.value ? theme.glassBgStrong : theme.glassBg}
                    style={mode === option.value ? { borderColor: theme.primary } : undefined}>
                    <ThemedText type="small" themeColor={mode === option.value ? 'primary' : 'text'}>
                      {PRO_THEMES.includes(option.value) && !isPro ? `🔒 ${option.label}` : option.label}
                    </ThemedText>
                  </GlassPanel>
                </Pressable>
              ))}
            </View>
          </View>

          <View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
              {t('settings.language')}
            </ThemedText>
            <DropdownField
              value={locale}
              options={LOCALES.map((item) => ({ value: item.code, label: item.nativeLabel }))}
              onSelect={(code) => {
                const next = LOCALES.find((item) => item.code === code);
                if (next) setLocale(next.code);
              }}
            />
          </View>

          <View>
            <View style={[styles.sectionLabel, styles.labelRow]}>
              <ThemedText type="small" themeColor="textSecondary">
                {t('settings.escalationTitle')}
              </ThemedText>
              <InfoButton
                accessibilityLabel={t('escalationInfo.a11y')}
                title={t('escalationInfo.title')}
                closeLabel={t('escalationInfo.ok')}>
                <ThemedText>{t('escalationInfo.intro')}</ThemedText>
                <GlassPanel contentStyle={styles.moves}>
                  {ESCALATION_MOVES.map(([from, to]) => (
                    <ThemedText key={from.id} type="smallBold">
                      {from.icon} {t(from.shortLabelKey)}  →  {to.icon} {t(to.shortLabelKey)}
                    </ThemedText>
                  ))}
                </GlassPanel>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('escalationInfo.same')}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('escalationInfo.example', { urgent: t(QUADRANTS[0].shortLabelKey) })}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('escalationInfo.revert')}
                </ThemedText>
              </InfoButton>
            </View>
            <DropdownField
              value={escalationDropdownKey}
              options={escalationDropdownOptions}
              onSelect={handleEscalationSelect}
            />
            {showCustomEscalation && (
              <TextField
                value={customEscalationText}
                onChangeText={handleCustomEscalationChange}
                placeholder={t('settings.escalationCustomPlaceholder')}
                keyboardType="numeric"
                style={styles.customEscalationInput}
              />
            )}
            <ThemedText type="small" themeColor="textSecondary" style={styles.escalationHint}>
              {t('settings.escalationHint')}
            </ThemedText>
          </View>

          <GlassPanel contentStyle={styles.switchRow}>
            <View style={styles.switchText}>
              <ThemedText type="smallBold">{t('settings.notifications')}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {notificationsDenied ? t('settings.notificationsDenied') : t('settings.notificationsHint')}
              </ThemedText>
            </View>
            <Switch value={notificationsEnabled} onValueChange={handleNotificationsToggle} />
          </GlassPanel>

          {notificationsEnabled && (
            <Pressable onPress={() => setMorningOpen(true)} accessibilityRole="button">
              <GlassPanel contentStyle={styles.switchRow}>
                <View style={styles.switchText}>
                  <ThemedText type="smallBold">{t('settings.morningTime')}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {t('settings.morningTimeHint')}
                  </ThemedText>
                </View>
                <View style={[styles.timePill, { backgroundColor: theme.backgroundSelected }]}>
                  <ThemedText type="small">{morningTime}</ThemedText>
                </View>
              </GlassPanel>
            </Pressable>
          )}

          {notificationsEnabled && (
            <GlassPanel contentStyle={styles.switchRow}>
              <View style={styles.switchText}>
                <ThemedText type="smallBold">{t('settings.overdueNudges')}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('settings.overdueNudgesHint')}
                </ThemedText>
              </View>
              <Switch value={overdueNudges} onValueChange={setOverdueNudges} />
            </GlassPanel>
          )}
          {notificationsEnabled && (
            <GlassPanel contentStyle={styles.switchRow}>
              <View style={styles.switchText}>
                <ThemedText type="smallBold">{t('settings.morningDigest')}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('settings.morningDigestHint')}
                </ThemedText>
              </View>
              <Switch value={morningDigest} onValueChange={setMorningDigest} />
            </GlassPanel>
          )}
          <TimePickerSheet
            visible={morningOpen}
            value={morningTime}
            title={t('settings.morningTime')}
            onClose={() => setMorningOpen(false)}
            onChange={setMorningTime}
          />
          <DeleteAccountSheet
            visible={passwordSheetOpen}
            onClose={() => setPasswordSheetOpen(false)}
            onConfirm={confirmDeleteWithPassword}
          />

          {!isLocal && <PrimaryButton title={t('settings.logout')} onPress={handleLogout} variant="danger" />}
          {!isLocal && <PrimaryButton title={t('settings.deleteAccount')} onPress={handleDeleteAccount} variant="danger" />}
          <LegalLinks />
        </ScrollView>
      </View>
      </SafeAreaView>
    </>
  );
}

const styles = StyleSheet.create({
  timePill: { height: 32, minWidth: 64, paddingHorizontal: Spacing.three, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  safeArea: {
    flex: 1,
  },
  inner: {
    flex: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
  },
  title: {
    fontSize: 22,
    marginBottom: Spacing.three,
  },
  content: {
    gap: Spacing.four,
    paddingBottom: Spacing.three,
  },
  card: {
    padding: Spacing.three,
    gap: Spacing.one,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
  },
  switchText: {
    flex: 1,
    gap: Spacing.one,
  },
  sectionLabel: {
    marginBottom: Spacing.two,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  moves: {
    padding: Spacing.three,
    gap: Spacing.two,
  },
  escalationHint: {
    marginTop: Spacing.two,
  },
  customEscalationInput: {
    marginTop: Spacing.two,
    maxWidth: 160,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chipWrapper: {
    flexShrink: 0,
  },
  chipContent: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
});
