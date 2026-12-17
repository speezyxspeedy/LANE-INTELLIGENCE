export type Language = 'en' | 'hi' | 'mr';

const dictionary = {
  en: {
    navExplore: 'Explore',
    navNavigate: 'Navigate',
    navParking: 'My Parking',
    navActivity: 'Activity',
    navProfile: 'Profile',
    exploreTitle: 'Explore parking',
    navigateTitle: 'Navigate',
    findParking: 'Find Parking',
    reserveParking: 'Reserve',
    navigateToParking: 'Navigate',
    bestParkingNearby: 'Best parking nearby',
    whyThisParking: 'Why this parking?',
    reportParking: 'Report parking',
    yourLocation: 'Your location',
    pickOnMap: 'Pick on map',
    myParkingTitle: 'My Parking',
    myParkingSubtitle: 'Manage your active session and upcoming reservations.',
    activityTitle: 'Parking history',
    activitySubtitle: 'Your completed bookings and parking sessions.',
    profileTitle: 'Profile',
    profileSubtitle: 'Your account, vehicle, saved places, and preferences.',
    trafficPanelTitle: 'Road conditions',
    noLiveTraffic: 'Estimated travel time',
    extendParking: 'Extend parking',
    endParking: 'End parking',
    findMyCar: 'Find my car',
  },
  hi: {
    navExplore: 'खोजें',
    navNavigate: 'नेविगेट',
    navParking: 'मेरी पार्किंग',
    navActivity: 'गतिविधि',
    navProfile: 'प्रोफ़ाइल',
    exploreTitle: 'पार्किंग खोजें',
    navigateTitle: 'नेविगेट',
    findParking: 'पार्किंग खोजें',
    reserveParking: 'बुक करें',
    navigateToParking: 'नेविगेट करें',
    bestParkingNearby: 'आसपास की सबसे अच्छी पार्किंग',
    whyThisParking: 'यह पार्किंग क्यों?',
    reportParking: 'पार्किंग की जानकारी दें',
    yourLocation: 'आपका स्थान',
    pickOnMap: 'मानचित्र पर चुनें',
    myParkingTitle: 'मेरी पार्किंग',
    myParkingSubtitle: 'अपनी सक्रिय पार्किंग और आगामी बुकिंग प्रबंधित करें।',
    activityTitle: 'पार्किंग इतिहास',
    activitySubtitle: 'आपकी सभी पिछली बुकिंग और पूर्ण पार्किंग सत्र।',
    profileTitle: 'प्रोफ़ाइल',
    profileSubtitle: 'आपका खाता, वाहन, सहेजे गए स्थान और प्राथमिकताएं।',
    trafficPanelTitle: 'सड़क की स्थिति',
    noLiveTraffic: 'अनुमानित यात्रा समय',
    extendParking: 'समय बढ़ाएं',
    endParking: 'पार्किंग समाप्त करें',
    findMyCar: 'मेरी कार खोजें',
  },
  mr: {
    navExplore: 'शोधा',
    navNavigate: 'नेव्हिगेट',
    navParking: 'माझे पार्किंग',
    navActivity: 'इतिहास',
    navProfile: 'प्रोफाइल',
    exploreTitle: 'पार्किंग शोधा',
    navigateTitle: 'नेव्हिगेट',
    findParking: 'पार्किंग शोधा',
    reserveParking: 'आरक्षित करा',
    navigateToParking: 'नेव्हिगेट करा',
    bestParkingNearby: 'जवळचे सर्वोत्तम पार्किंग',
    whyThisParking: 'हे पार्किंग का निवडावे?',
    reportParking: 'पार्किंग कळवा',
    yourLocation: 'तुमचे ठिकाण',
    pickOnMap: 'नकाशावर निवडा',
    myParkingTitle: 'माझे पार्किंग',
    myParkingSubtitle: 'तुमची सक्रिय पार्किंग आणि आगामी बुकिंग व्यवस्थापित करा.',
    activityTitle: 'पार्किंग इतिहास',
    activitySubtitle: 'तुमची आरक्षणे आणि पूर्ण झालेले पार्किंग सत्र.',
    profileTitle: 'प्रोफाइल',
    profileSubtitle: 'तुमचे खाते, वाहन, जतन केलेली ठिकाणे आणि प्राधान्ये.',
    trafficPanelTitle: 'रस्त्याची स्थिती',
    noLiveTraffic: 'अंदाजे प्रवास वेळ',
    extendParking: 'वेळ वाढवा',
    endParking: 'पार्किंग समाप्त करा',
    findMyCar: 'माझी कार शोधा',
  },
} as const;

export type TranslationKey = keyof typeof dictionary.en;

export function currentLanguage(): Language {
  try {
    const raw = JSON.parse(localStorage.getItem('lane-profile') ?? '{}') as { language?: string };
    if (raw.language === 'hi' || raw.language === 'mr') return raw.language;
  } catch {
    // Fallback to English.
  }
  return 'en';
}

export function t(key: TranslationKey, lang = currentLanguage()): string {
  return dictionary[lang]?.[key] ?? dictionary.en[key];
}
