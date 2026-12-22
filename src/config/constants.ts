export const SUPPORTED_LANGUAGES = [
  {
    code: "en",
    name: "English",
    nativeName: "English",
    isDefault: true,
  },
  {
    code: "te",
    name: "Telugu",
    nativeName: "తెలుగు",
    isDefault: false,
  },
  {
    code: "hi",
    name: "Hindi",
    nativeName: "हिन्दी",
    isDefault: false,
  },
  {
    code: "ta",
    name: "Tamil",
    nativeName: "தமிழ்",
    isDefault: false,
  },
  {
    code: "kn",
    name: "Kannada",
    nativeName: "ಕನ್ನಡ",
    isDefault: false,
  },
  {
    code: "ml",
    name: "Malayalam",
    nativeName: "മലയാളം",
    isDefault: false,
  },
];

export const OTP_PURPOSES = {
  LOGIN: "LOGIN",
  REGISTER: "REGISTER",
  DELETE_ACCOUNT: "DELETE_ACCOUNT",
};

export const USER_ROLES = {
  USER: "user",
  ADMIN: "admin",
};

export const OTP_CONFIG = {
  /** Number of digits in the OTP (4 as per the UI design) */
  LENGTH: 4,
  /** OTP validity window in minutes — 10 min as per product spec */
  EXPIRY_MINUTES: Number(process.env.OTP_EXPIRY_MINUTES) || 10,
  /** Minimum wait time before allowing a resend request — 30 s as per product spec */
  RESEND_COOLDOWN_SECONDS:
    Number(process.env.OTP_RESEND_COOLDOWN_SECONDS) || 30,
  /** Maximum wrong attempts before OTP is invalidated */
  MAX_ATTEMPTS: 3,
  /** Short-window phone OTP cap duration in minutes (default: 30 minutes) */
  PHONE_WINDOW_MINUTES: Number(process.env.OTP_PHONE_WINDOW_MINUTES) || 30,
  /** Maximum OTP send/resend requests per phone number within PHONE_WINDOW_MINUTES */
  HOURLY_LIMIT_PER_PHONE: Number(process.env.OTP_HOURLY_LIMIT_PER_PHONE) || 5,
  /** Maximum OTP send/resend requests per phone number within 24 hours */
  DAILY_LIMIT_PER_PHONE: Number(process.env.OTP_DAILY_LIMIT_PER_PHONE) || 20,
  /** Device-ID sliding window (seconds) for OTP send/resend requests */
  DEVICE_SEND_WINDOW_SECONDS:
    Number(process.env.OTP_DEVICE_SEND_WINDOW_SECONDS) || 900,
  /** Maximum OTP send/resend requests per Device ID per window */
  DEVICE_SEND_MAX_REQUESTS:
    Number(process.env.OTP_DEVICE_SEND_MAX_REQUESTS) || 6,
  /** Device-ID sliding window (seconds) for OTP verify requests */
  DEVICE_VERIFY_WINDOW_SECONDS:
    Number(process.env.OTP_DEVICE_VERIFY_WINDOW_SECONDS) || 900,
  /** Maximum OTP verify requests per Device ID per window */
  DEVICE_VERIFY_MAX_REQUESTS:
    Number(process.env.OTP_DEVICE_VERIFY_MAX_REQUESTS) || 15,
  /** IP-based sliding window (seconds) for OTP send/resend requests (shared Wi-Fi safety net) */
  IP_SEND_WINDOW_SECONDS: Number(process.env.OTP_IP_SEND_WINDOW_SECONDS) || 900,
  /** Maximum OTP send/resend requests per IP per window */
  IP_SEND_MAX_REQUESTS: Number(process.env.OTP_IP_SEND_MAX_REQUESTS) || 60,
  /** IP-based sliding window (seconds) for OTP verify requests */
  IP_VERIFY_WINDOW_SECONDS:
    Number(process.env.OTP_IP_VERIFY_WINDOW_SECONDS) || 900,
  /** Maximum OTP verify requests per IP per window */
  IP_VERIFY_MAX_REQUESTS: Number(process.env.OTP_IP_VERIFY_MAX_REQUESTS) || 100,
};
