const PREFIX = 'pdfedit_';

export const Storage = {
  get(key, fallback = null) {
    try {
      const val = localStorage.getItem(PREFIX + key);
      if (val === null) return fallback;
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  },

  set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // storage full — ignore
    }
  },

  remove(key) {
    localStorage.removeItem(PREFIX + key);
  }
};
