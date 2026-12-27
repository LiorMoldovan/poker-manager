/**
 * App Version Management
 * Increment version with each change for tracking purposes
 * Last deploy trigger: 2026-04-20-v2
 */

export const APP_VERSION = '6.45.2';

export interface ChangelogEntry {
  version: string;
  date: string;
  changes: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '6.45.2',
    date: '2026-12-27',
    changes: [
      '🛠️ הצגת פרטי אבחון במסך שגיאת טעינה',
    ],
  },
  {
    version: '6.45.1',
    date: '2026-12-27',
    changes: [
      '🏆 הצגת פודיומי עונה וחציון בארון הגביעים',
      '📊 פירוט אחיד של רווח עונה וחציונים',
      '🎯 שינוי תואר הצלף לאחוזי ניצחון',
    ],
  },
  {
    version: '6.45.0',
    date: '2026-12-27',
    changes: [
      '🤖 שדרוג מנוע ה-AI למודל Gemini 4 Hydrogen',
      '🔮 מיקוד התחזית בסיפורי השחקנים ופתיחת תקופה',
      '🏆 זיהוי שיאי רווח מצטברים לחציון ולשנה',
      '🎭 תזכורת לאדמינים לרענון תכונות שחקנים',
    ],
  },
  {
    version: '6.44.19',
    date: '2026-12-06',
    changes: [
      '🕒 תיקון שמירת שעת התחלה מול השרת',
    ],
  },
  {
    version: '6.44.18',
    date: '2026-12-06',
    changes: [
      '🕒 תיקון שמירת שעת התחלה בעריכת סקר',
    ],
  },
  {
    version: '6.44.17',
    date: '2026-12-06',
    changes: [
      '🕒 עריכת שעת התחלה בסקר קיים',
    ],
  },
  {
    version: '6.44.16',
    date: '2026-11-29',
    changes: [
      '✨ הסרת סוגריים מסביב לסכומים במוקד האישי',
    ],
  },
  {
    version: '6.44.15',
    date: '2026-11-29',
    changes: [
      '🔤 פונט עבה וקריא יותר בסיכום ובטיזר החודש',
      '🏷️ הפרדת סטיקרים לשורה נפרדת ללא התנגשות עם כותרות',
      '↔️ קיבוע כיוון סימני פלוס ושקל בבידוד דו-כיווני מלא',
      '✂️ צמצום מספר הכרטיסיות לקריאה מהירה ללא גלילה ארוכה',
    ],
  },
  {
    version: '6.44.14',
    date: '2026-11-29',
    changes: [
      '🔤 הגדלת גופן וקריאות בסיכום ובטיזר החודש',
      '⚔️ איחוד מאבקי הפודיום והמיקום לפסקאות קצרות',
      '🖼️ תיקון גלישת כותרת בבאנר השיתוף לוואטסאפ',
    ],
  },
  {
    version: '6.44.13',
    date: '2026-11-29',
    changes: [
      '📱 קיצור תוויות כפתורי החודש במסך הבית לסלולר',
    ],
  },
  {
    version: '6.44.12',
    date: '2026-11-29',
    changes: [
      '🔭 כרטיס תחזית ומצב חודש חדש עם שיתוף לוואטסאפ',
      '🎬 מעבר אוטומטי לסיכום חודש בסיום משחקי החודש',
      '🏆 זיהוי שיאי כל הזמנים בחודש ובערב בודד',
      '↔️ תיקון כיוון סימני פלוס ומינוס והתאמה לסלולר',
    ],
  },
  {
    version: '6.44.10',
    date: '2026-11-22',
    changes: [
      '🛠️ תיקון שמירת עריכת הגדרות סקר פתוח',
      '🔔 תיקון שליחת התראות פוש בהצבעות מרובות',
      '⚠️ הצגת הודעת שגיאה ישירות בחלונית העריכה',
    ],
  },
  {
    version: '6.44.9',
    date: '2026-11-19',
    changes: [
      '⚡ האצת הפקת תחזית וקיצור זמני חשיבה',
      '🛡️ שרשרת גיבוי חסינה לעומסי שרתי גוגל',
      '⏱️ מניעת נפילת תחזית בטיימאאוט רשת',
    ],
  },
  {
    version: '6.44.8',
    date: '2026-11-19',
    changes: [
      '📐 הפרדת התרעת עדכון תחזית משורת הכותרת',
      '📱 מניעת דחיסה וחפיפת טקסט בעמוד הבית',
      '✨ התאמת מלבן הסבר צירים תחת גרף האופי',
    ],
  },
  {
    version: '6.44.7',
    date: '2026-11-19',
    changes: [
      '🔮 שדרוג איכות, מהירות ודיוק תחזית ה-AI',
      '🔄 מאזן מוביל, תחתית ומפגש אחרון בגרעין ותיק',
      '📊 הפרדה מדויקת בין סיום ברווח למקום 1 בהרכב',
      '🎯 כיול צירי ואחוזוני סגנון שחקן',
    ],
  },
  {
    version: '6.44.5',
    date: '2026-11-19',
    changes: [
      '🔄 יישור כיוון כרונולוגי בין כרטיסיות לגרף מגמה',
      '📐 הפרדת מספרי ציר Y מתאריכי ציר X בגרפים',
      '📸 הסתרת כפתורי עזר בצילום מסך לוואטסאפ',
    ],
  },
  {
    version: '6.44.4',
    date: '2026-11-19',
    changes: [
      '🔔 התראת הקפצה אישית מרשימת המתנה',
      '🔄 פוש ועדכון קבוצתי בשינוי הרכב',
      '🔮 התראה וזיהוי אי-התאמה בתחזית',
      '⏱️ הגדלת זמן המתנה ל-AI מ-25 ל-120 שניות',
      '🎯 מנוע אפיון סגנון רב-ממדי מבוסס נתונים',
      '📈 ציר וגרף התפתחות אופי לאורך חציונים',
      '✂️ חיתוך סמנטי מושלם לשיתוף כרטיס שחקן',
    ],
  },
  {
    version: '6.44.3',
    date: '2026-11-15',
    changes: [
      '📊 תיעוד פעילות מפורט לפי לשוניות ועמודים',
      '🎯 פירוט מדויק של גרפים, סטטיסטיקות והגדרות',
      '🟢 עדכון מסך נוכחי מדויק במחוברים עכשיו',
    ],
  },
  {
    version: '6.44.2',
    date: '2026-11-15',
    changes: [
      '👥 סף שחקן פעיל לפי 33% ממשחקי התקופה',
      '✂️ פיצול תמונת שיתוף עכביש ל-2 חלקים',
      '🔍 סלקטור שחקנים מותאם לפי סף פעילות',
    ],
  },
  {
    version: '6.44.1',
    date: '2026-11-15',
    changes: [
      '👥 הצגת כלל הפעילים בתקופה במפת האופי',
      '🛡️ הגנה למקרי קצה של תחילת תקופה',
      '🎯 התאמת סלקטור שחקנים דינמי לפי פעילות',
    ],
  },
  {
    version: '6.44.0',
    date: '2026-11-15',
    changes: [
      '🎯 שילוב מבחן תחזית בסיכומי המשחק',
      '🔄 יישור כיווניות ממוצעי ניצחון והפסד',
      '📐 הסבר פשוט למדד התנודתיות בכרטיס',
    ],
  },
  {
    version: '6.43.3',
    date: '2026-11-15',
    changes: [
      '🔄 יישור כיווניות ממוצעי ניצחון והפסד',
      '📐 הסבר פשוט למדד התנודתיות בכרטיס השחקן',
      '⚖️ איזון חכם בהצגת סטיית תקן וממוצע ריבאי',
    ],
  },
  {
    version: '6.43.2',
    date: '2026-11-15',
    changes: [
      '⚖️ איזון חכם בהצגת סטיית תקן וממוצע ריבאי',
      '🛡️ שילוב תנודתיות שגרתית במדדי היציבות',
      '🎯 אפיון פער ריבאי רק בסטייה מובהקת מהשולחן',
    ],
  },
  {
    version: '6.43.1',
    date: '2026-11-15',
    changes: [
      '🎯 תיקון חישוב שיא כניסות לערב',
      '✍️ אפיון טבעי ומגוון לפרופיל השחקן',
      '🗣️ פישוט ניסוחים והסרת מונחים מבלבלים',
    ],
  },
  {
    version: '6.43.0',
    date: '2026-11-15',
    changes: [
      '🧠 מנוע תובנות דינמי וייחודי לכל שחקן בעכביש',
      '🔄 שקלול ריבאיים מול ממוצע הקבוצה במפת הסגנון',
      '📊 הצגת ממוצע ניצחון מול הפסד וציון הקבוצה',
      '🔔 שיפור אמינות התראות פוש וסגירת סקרים',
    ],
  },
  {
    version: '6.42.1',
    date: '2026-11-12',
    changes: [
      '🎯 דיוק ניסוחי פלוס/מינוס ואבחנות בטאב הסגנון',
    ],
  },
  {
    version: '6.42.0',
    date: '2026-11-12',
    changes: [
      '🎭 טאב סגנון חדש עם מפת 4 רבעים',
      '🕸️ גרף עכביש אישי מול ממוצע השולחן',
      '📊 ניתוח אופי מבוסס ריבאיים, סטיית תקן ורווחיות',
      '👥 בחירת אורחים ספציפיים ושיתוף מהיר לוואטסאפ',
    ],
  },
  {
    version: '6.41.0',
    date: '2026-11-12',
    changes: [
      '📈 גרפי מגמות מותאמים למובייל עם תאריכים ומיקוד',
      '🔎 ניתוח מגמות השולחן עם פירוט בלחיצה',
      '🆚 שיתוף ראש בראש ושיפור תצוגת השוואה',
      '⚡ טווחים מהירים ל־5 ו־10 משחקים אחרונים',
      '📊 שיפורי דיוק בפעילות, גביעים וסטטיסטיקות',
    ],
  },
  {
    version: '6.40.7',
    date: '2026-11-08',
    changes: [
      '🔥 איחוד שיאים מרובים לכרטיס הישג כפול',
      '👥 שילוב אורחים פעילים לפי מספר הופעות',
      '💎 שימור כלל השיאים האישיים המשמעותיים',
      '⚖️ שקלול מופעים לפני סיווג שחקן',
    ],
  },
  {
    version: '6.40.6',
    date: '2026-11-08',
    changes: [
      '🛡️ תיקון דירוג הגנה בסיפורי צמרת',
      '🌟 דגש ואיזכורים מועשרים לליכטר ואייל',
      '👑 הבחנה מדויקת בין פסגה לסגנות ופודיום',
      '🚫 החרגת שחקני משחק בודד מסיפורים ופרסים',
      '🎙️ הנחיית פרשן AI להתמקדות בקבועים',
    ],
  },
  {
    version: '6.40.5',
    date: '2026-11-08',
    changes: [
      '📱 תצוגה מרווחת וקריאה של שמות השחקנים',
      '🚪 כפתור סיום מוקדם קומפקטי במשחק החי',
      '⚖️ איזון חשיפה מלא בין כל השחקנים',
      '🛡️ סיפורי הגנה ועוגן עונתיים לחרדון וליכטר',
      '🔥 כרטיס מנוע אקשן ומחויבות לסגל ואייל',
    ],
  },
  {
    version: '6.40.4',
    date: '2026-11-08',
    changes: [
      '⚡ איחוד רצפי ניצחונות לכרטיס שיא בודד',
      '👑 חישוב מהפכים בצמרת ותיקון פערים',
      '👥 חלון פירוט שחקנים פעילים ואורחים',
      '🎙️ שדרוג ניתוח עומק טקטי לפאנל הפרשן',
      '🎯 גיוון סיפורים לכלל השחקנים הקבועים',
    ],
  },
  {
    version: '6.40.3',
    date: '2026-11-08',
    changes: [
      '📤 חלוקה ל-4 כרטיסים נפרדים לוואטסאפ',
      '⚡ כרטיס שיאים ותגליות עצמאי',
      '📖 כרטיס סיפורי תנודות ועונה מובחן',
      '🎙️ כרטיס ניתוח פרשן ייעודי',
    ],
  },
  {
    version: '6.40.2',
    date: '2026-11-08',
    changes: [
      '🏆 ארון גביעים נקי וממוקד לשחקן',
      '🤖 פרשנות AI אוטומטית ומסונכרנת בענן',
      '📤 שיתוף סיכום תקופה ב-2 חלקים לוואטסאפ',
    ],
  },
  {
    version: '6.40.1',
    date: '2026-11-08',
    changes: [
      '🤖 פרשנות AI אוטומטית לכל חודש',
      '💾 שמירה וסנכרון ענן מיידי לכולם',
      '✨ שילוב מובנה בכרטיס הסיכום',
    ],
  },
  {
    version: '6.40.0',
    date: '2026-11-08',
    changes: [
      '⚡ ניתוח שינויי מומנטום ותפניות בעונה',
      '⚔️ מעקב סגירת פערים בצמרת ושבירת בצורת',
      '🎙️ שדרוג פרשנות מבוססת תפניות',
    ],
  },
  {
    version: '6.39.9',
    date: '2026-11-08',
    changes: [
      '👑 שיאי כל הזמנים בסיכום תקופה',
      '📖 סיפורי מפתח ותנודות בדירוג',
      '🗑️ הסרת נתוני גודל הקופה',
    ],
  },
  {
    version: '6.39.8',
    date: '2026-11-08',
    changes: [
      '⚡ שבירת שיאים ותגליות בסיכום תקופה',
      '📐 עיצוב סיכום קומפקטי ועשיר במידע',
      '🗑️ הסרת קופה כוללת וייעול נתונים',
    ],
  },
  {
    version: '6.39.7',
    date: '2026-11-08',
    changes: [
      '🏆 ארון גביעים ממוקד זכיות מרכזיות',
      '🎬 סיכום תקופה בכרטיסייה אחת מאוחדת',
      '🔄 מלך הריבאי לפי ממוצע למשחק',
    ],
  },
  {
    version: '6.39.6',
    date: '2026-11-05',
    changes: [
      '📤 כפתור שיתוף וואטסאפ לכרטיסיית הפודיום',
      '🏷️ הסרת המילה Wrapped מעמוד הבית',
    ],
  },
  {
    version: '6.39.5',
    date: '2026-11-05',
    changes: [
      '🔄 תואר מלך הריבאי במקום המממן',
      '🎯 שילוב הרווח בפועל בנתוני הקניות',
    ],
  },
  {
    version: '6.39.4',
    date: '2026-11-05',
    changes: [
      '🎨 דרופדאון חודשים בעיצוב כהה ואחיד',
      '📤 כפתור שיתוף וואטסאפ אלגנטי ויחיד',
      '❌ מניעת התנגשויות בכותרת הסיכום',
    ],
  },
  {
    version: '6.39.3',
    date: '2026-11-05',
    changes: [
      '⚡ טעינה מהירה ובטוחה של האפליקציה',
      '🎬 סיכום תקופה ב-2 כרטיסיות ממוקדות',
      '🎯 הסרת כפילויות של נתונים ותארים',
    ],
  },
  {
    version: '6.39.2',
    date: '2026-11-05',
    changes: [
      '📤 התאמת כפתור שיתוף תמונה לוואטסאפ',
      '🎨 עידון באנרים וכפתורי תקופה לכחול אלגנטי',
    ],
  },
  {
    version: '6.39.1',
    date: '2026-11-05',
    changes: [
      '🎬 צמצום סיכום תקופה ל-3 כרטיסיות ממוקדות',
      '📲 כפתור שיתוף ישיר לוואטסאפ במודאל',
      '🏆 עיצוב נקי ויוקרתי לארון הגביעים',
      '🎨 התאמת גוונים ועידון מסגרות בסלולר',
      '❌ מניעת דריסת טקסט בכותרת הסיכום',
    ],
  },
  {
    version: '6.39.0',
    date: '2026-11-05',
    changes: [
      '🚪 סיום ערב מוקדם בלייב עם סכום מוצהר',
      '✓ השלמה אוטומטית של שחקנים שסיימו בספירת צ\'יפים',
      '🎬 סיכום תקופה חודשי וחצי שנתי בסטוריז',
      '🏆 ארון גביעים אישי ומטריצת חודשים שנתית',
      '🥇 היכל תהילה היסטורי לאלופי החודשים',
      '📤 שיתוף אינפוגרפיקת סיכום חודשי לוואטסאפ',
    ],
  },
  {
    version: '6.38.24',
    date: '2026-11-04',
    changes: [
      '🟣 צבע סגול ייחודי לרשימת ההמתנה',
      '🔔 פירוט המתנה והעדפה בפוש ובמיילים',
      '📤 ליטוש תמונות השיתוף לוואטסאפ',
    ],
  },
  {
    version: '6.38.23',
    date: '2026-11-04',
    changes: [
      '⏳ רשימת המתנה פורמלית עם קידום אוטומטי',
      '⭐ בחירת יום מועדף בסקרים מרובי תאריכים',
      '👑 שובר שוויון לפי יום מועדף',
    ],
  },
  {
    version: '6.38.22',
    date: '2026-10-25',
    changes: [
      '🔒 חסימת כרטיס מיילים לקבוצות משניות',
      '🎯 דיוק בדיקת התאמה מול EmailJS',
      '⚙️ זיהוי קבוצת ברירת מחדל מרכזית',
    ],
  },
  {
    version: '6.38.21',
    date: '2026-10-25',
    changes: [
      '🧹 הסרת שעת תזכורת ערב מעריכת סקר',
      '⚖️ איזון עומס העברות בהתחשבנות סופית',
      '🔒 הגבלת צפייה במכסת מיילים לסופר אדמין',
      '🏢 שמירת קבוצה אחרונה פעילה במעבר',
      '📅 דיוק בדיקת תאריכים בסקר אוטומטי',
    ],
  },
  {
    version: '6.38.20',
    date: '2026-10-18',
    changes: [
      '🔔 הצגת כל משימות התזכורת בהיסטוריית פוש',
      '🏷️ כותרת "רשומים לקבלת התראה" בהגדרות',
      '📱 באנר מנויים קומפקטי ומותאם למובייל',
      '🧹 הסרת קוביית סה״כ נמסרו בהגדרות',
    ],
  },
  {
    version: '6.38.19',
    date: '2026-10-18',
    changes: [
      '✏️ עריכת שם תזכורת קיימת בסקר',
      '🏷️ קיצור כותרת וכפתור תזכורת במובייל',
      '🎯 תזכורת "אעדכן" ממוקדת לפי ימים',
      '👥 הכללת מתלבטים שאישרו ימים אחרים',
    ],
  },
  {
    version: '6.38.18',
    date: '2026-10-18',
    changes: [
      '📱 התאמת ממשק תזכורות סקר למובייל',
      '🎯 תפריט נגלל מעוצב לבחירת מועד תזכורת',
      '🧹 ביטול כפילות שעת תזכורת בהגדרות',
      '📋 איחוד שורת סטטוס מסירה בהיסטוריית פוש',
      '🧹 הסרת תגיות מיותרות בהיסטוריית פוש',
    ],
  },
  {
    version: '6.38.17',
    date: '2026-10-18',
    changes: [
      '🎯 דיוק נמעני פוש בעדכון הצבעה',
      '🌐 תרגום עברי מלא בהיסטוריית פוש',
    ],
  },
  {
    version: '6.38.16',
    date: '2026-10-18',
    changes: [
      '⏰ ניהול מלא של תזכורות לסקר',
      '➕ הוספה ומחיקה של תזכורות מותאמות',
      '🔘 הפעלה וכיבוי של תזכורות סקר',
      '🔄 תיקון כפילות אייקון רענון בפוש',
      '📋 פירוט מסירה בפוש לעומת מייל',
    ],
  },
  {
    version: '6.38.15',
    date: '2026-10-18',
    changes: [
      '⏰ שעת תזכורת ערב הוקדמה ל-18:00',
      '⚙️ הגדרת שעת תזכורת ב-UI',
      '🚀 שליחת התראות מיידית בפתיחת סקר',
      '📊 היסטוריית התראות פוש בהגדרות',
      '✉️ תזכורת במייל לקבועים ללא פוש',
    ],
  },
  {
    version: '6.38.14',
    date: '2026-10-11',
    changes: [
      '🔄 Highlight almost-full N-1 matchups in core',
      '👑 Returning combo depth for seasoned sub-cores',
      '🎭 Allow full-table reunion phrasing when returning',
    ],
  },
  {
    version: '6.38.13',
    date: '2026-10-11',
    changes: [
      '🎭 Narrative touchpoints for all teaser players',
      '🚫 Ban comma-separated name dumps in teaser',
    ],
  },
  {
    version: '6.38.12',
    date: '2026-10-11',
    changes: [
      '🎯 No roster dumps in teaser',
      '🛡️ Resolve veteran core teaser contradictions',
      '🎲 Deduplicate repetitive negative buzzwords across players',
    ],
  },
  {
    version: '6.38.11',
    date: '2026-10-11',
    changes: [
      '🗣️ Plural verb agreement for joining players',
      '🚫 Ban single-game streak phrasing across AI',
      '✨ Hebrew grammar sanitization on generated text',
    ],
  },
  {
    version: '6.38.10',
    date: '2026-10-11',
    changes: [
      '🎮 Explicit landmark career games in forecast cards',
      '🎯 Highlight milestone proximity across career games',
    ],
  },
  {
    version: '6.38.9',
    date: '2026-10-11',
    changes: [
      '🏆 Multi-scope records across career, year, half',
      '⏱️ Clear scope attribution on all records',
      '🎯 Highlights streak proximity across scopes',
    ],
  },
  {
    version: '6.38.8',
    date: '2026-10-11',
    changes: [
      '🚫 Banned repetitive all-time money gaps',
      '🎯 Prioritize streak records and rank battles',
      '⏱️ Clear period attribution for veteran core',
      '✨ Smart optional veteran core teaser mentions',
    ],
  },
  {
    version: '6.38.7',
    date: '2026-10-11',
    changes: [
      '🎯 Negative forecasts enforce damage control',
      '🚫 Banned turnaround language on losses',
      '🛡️ Synchronized forecast surprises with signs',
    ],
  },
  {
    version: '6.38.6',
    date: '2026-10-11',
    changes: [
      '🎯 Forecast tone matches prediction direction',
      '📝 Richer data-grounded player forecast stories',
      '🔄 Smart veteran lineup core detection',
    ],
  },
  {
    version: '6.38.5',
    date: '2026-10-11',
    changes: [
      '🚫 Removed AI meta-text from forecasts',
      '🥊 Head-to-head rivalries in forecast stories',
      '🏠 Deep poker analysis for host players',
      '✨ Diverse narrative angles across all players',
    ],
  },
  {
    version: '6.38.4',
    date: '2026-10-11',
    changes: [
      '🔮 Rational justification for numerical forecasts',
      '👥 Guaranteed all participants in teaser',
      '📝 Guaranteed all participants in game summary',
    ],
  },
  {
    version: '6.38.3',
    date: '2026-10-11',
    changes: [
      '🗳️ Confirmed voters in poll share card',
      '🟢 Green chips for confirmed poll voters',
      '🔮 Forecast text matches prediction direction',
      '🛡️ Block contradictory winning/losing forecast tone',
    ],
  },
  {
    version: '6.38.2',
    date: '2026-10-11',
    changes: [
      '🗳️ Unvoted regulars shown in poll share',
      '🔴 Red chips for pending poll voters',
    ],
  },
  {
    version: '6.38.1',
    date: '2026-10-09',
    changes: [
      '⏰ Reset poll sentinel on schedule change',
      '🛡️ Guard against stale auto-poll triggers',
      '🔥 Accurate active streaks and AI records',
    ],
  },
  {
    version: '6.38.0',
    date: '2026-09-29',
    changes: [
      '🪙 WhatsApp chat chips and rebuys backfill',
      '📍 Verified historical game locations updated',
    ],
  },
  {
    version: '6.37.0',
    date: '2026-09-29',
    changes: [
      '📊 Rebuy avg based on data games only',
      '⚠️ Rebuy missing-data note updated',
      '🏛️ Historical locations and chips backfill',
    ],
  },
  {
    version: '6.36.0',
    date: '2026-09-28',
    changes: [
      '📍 Distinct shelter venues for Lichter and Herzog',
      '🏛️ Backfilled locations for historical game nights',
    ],
  },
  {
    version: '6.35.0',
    date: '2026-09-21',
    changes: [
      '📤 Share button per location card',
      '🔍 Richer player location summary popup',
      '📊 Metric picker switched to dropdown',
      '📍 Venue name normalized to shelter',
    ],
  },
  {
    version: '6.34.1',
    date: '2026-09-21',
    changes: [
      '⚡ Align location totals with rounded games',
    ],
  },
  {
    version: '6.34.0',
    date: '2026-09-21',
    changes: [
      '📍 Compact location matrix and cards view',
      '💀 Skull icon for last place in location',
      '🔍 Interactive game details popup per cell',
      '📐 Fixed plus and minus sign alignment',
    ],
  },
  {
    version: '6.33.2',
    date: '2026-09-21',
    changes: [
      '⚡ One-click browser launch and copy for IDE login',
    ],
  },
  {
    version: '6.33.1',
    date: '2026-09-20',
    changes: [
      '⚡ Seamless Google auth bridge in Antigravity UI',
    ],
  },
  {
    version: '6.33.0',
    date: '2026-09-20',
    changes: [
      '📍 Location performance comparison matrix in stats',
      '👑 Best earner highlight per game location',
      '📸 Image share button for location matrix',
    ],
  },
  {
    version: '6.32.0',
    date: '2026-09-14',
    changes: [
      '🎯 Win rate with and without each opponent',
      '🔁 Forecasts retry instead of falling back to template',
      '🚫 No more invented "steadiest player" claims',
    ],
  },
  {
    version: '6.31.0',
    date: '2026-09-14',
    changes: [
      '🎯 Forecasts lead with what is at stake',
      '🏅 Career landmarks like game 150 get a mention',
      '📊 Summary puts table changes first',
      '✍️ Fewer filler lines in forecasts',
      '🗣️ Voice pronounces player names correctly',
      '🔢 Voice fixes male/female number errors',
      '💯 Voice reads ranks, decimals and thousands right',
    ],
  },
  {
    version: '6.30.0',
    date: '2026-09-14',
    changes: [
      '💸 Fewer tiny amounts in settlements',
      '🧾 Near-even players settle with one person',
      '⚡ Summary page no longer waits for AI',
      '✂️ AI text never cut off mid-sentence',
    ],
  },
  {
    version: '6.29.0',
    date: '2026-09-09',
    changes: [
      '🔕 No notifications between 23:00 and 07:00',
      '⏰ Automatic reminders for non-voters',
      '⏳ Reminders before held seats are released',
      '🔔 Vote-change alerts are now your own setting',
      '🚫 Guests see why a date is blocked',
      '🎯 AI names the period for every record',
      '📊 Superlatives reserved for genuinely big results',
      '✍️ Fewer forecasts fall back to filler text',
    ],
  },
  {
    version: '6.28.0',
    date: '2026-09-06',
    changes: [
      '🧠 Forecasts and summaries on newest Gemini model',
      '✨ Richer, less repetitive AI writing',
      '🔁 Four-model fallback chain for AI text',
      '📅 Retiring models replaced before shutdown',
      '🔍 Owner can check models against Google',
    ],
  },
  {
    version: '6.27.0',
    date: '2026-09-06',
    changes: [
      '👥 Poll timer shows which regulars are missing',
      '💡 Host suggestion lists all venue options',
      '📅 Host suggestion shows the date it ranks',
      '📍 Only saved venues offered for hosting',
      '🏠 Shelter venue no longer merged into a player',
    ],
  },
  {
    version: '6.26.0',
    date: '2026-09-06',
    changes: [
      '🔔 Poll opening alert now reaches everyone',
      '🎉 "Game is full" alert to the whole group',
      '📱 Phone and PC no longer cancel each other',
      '🔕 Fewer missed alerts from lost registrations',
    ],
  },
  {
    version: '6.25.0',
    date: '2026-08-25',
    changes: [
      '🔔 Alert when a picked poll opens to guests',
      '⏰ Polls open on time without opening the app',
      '🌙 No poll alerts between 23:00 and 08:00',
      '🗳 No vote prompt before voting is open to you',
      '🔒 Security hardening on scheduled jobs',
    ],
  },
  {
    version: '6.24.1',
    date: '2026-08-25',
    changes: [
      '🪑 No guest invites when picked date is full',
    ],
  },
  {
    version: '6.24.0',
    date: '2026-08-25',
    changes: [
      '🚪 Guests invited once all regulars voted',
      '🪑 Early opening still needs a free seat',
      '⏳ Timer reads "opens within", not exact time',
    ],
  },
  {
    version: '6.23.0',
    date: '2026-08-24',
    changes: [
      '🗳 Voting stays open on the picked date',
      '🏠 Hosting suggestion when picking a date',
      '📍 Filter statistics by venue',
      '💀 New records: worst nights & months',
      '✉️ Email toggles now honored on every device',
      '🎉 No more duplicate "date set" + "game full"',
    ],
  },
  {
    version: '6.22.0',
    date: '2026-07-12',
    changes: [
      '🚪 New attendance streak records',
      '🏅 Longest & current run per player',
      '👆 Tap a streak to see its games',
    ],
  },
  {
    version: '6.21.1',
    date: '2026-07-12',
    changes: [
      '🐛 Fix crash when ending a game',
      '📱 Slimmer chip-count bar on mobile',
      '🔢 Count verdict worded in chips',
    ],
  },
  {
    version: '6.21.0',
    date: '2026-07-12',
    changes: [
      '🏠 Home shows your current attendance streak',
      '🔢 Chip count flags negligible gaps calmly',
      '⏳ Mid-count shortage reads "still counting"',
    ],
  },
  {
    version: '6.20.0',
    date: '2026-07-12',
    changes: [
      '🎯 Game summary records now accurate',
      '🏆 Summary flags rank passes & streaks',
      '🔮 Forecast standouts scoped to players present',
      '🔢 Chip count shows surplus or shortage',
    ],
  },
  {
    version: '6.19.0',
    date: '2026-07-09',
    changes: [
      '📊 Buy-in avg & max count rebuys only',
      '📅 Pick first or second half per table',
      '📅 Dropdown hides the current period',
    ],
  },
  {
    version: '6.18.3',
    date: '2026-07-05',
    changes: [
      '📊 Half buy-ins show exact in stats (no rounding)',
    ],
  },
  {
    version: '6.18.2',
    date: '2026-06-28',
    changes: [
      '🛡 Half buy-ins now save correctly',
      '🩹 Game no longer lost when using ½ buy-in',
    ],
  },
  {
    version: '6.18.1',
    date: '2026-06-23',
    changes: [
      '🩹 Small chip stacks no longer collapse to 0k/1k',
      '📱 Chip totals exact for low-value games',
    ],
  },
  {
    version: '6.18.0',
    date: '2026-06-15',
    changes: [
      '🎟 Guests invited only when a seat is free',
      '🛡 A regular\'s "maybe" holds a seat first',
      '🤫 Dropped the "reserved for regulars" note',
      '🔔 New-vote push differs from a vote change',
    ],
  },
  {
    version: '6.17.2',
    date: '2026-06-14',
    changes: [
      '🗓 Auto-schedule no longer opens the poll twice',
      '🛡 Server cron is now the only poll opener',
    ],
  },
  {
    version: '6.17.1',
    date: '2026-06-10',
    changes: [
      '🔮 Forecast text now matches the prediction',
      '🛡 Block upbeat headlines on losing forecasts',
    ],
  },
  {
    version: '6.17.0',
    date: '2026-06-09',
    changes: [
      '🧪 Test your personal Gemini key',
      '⚠️ Forecast shows the real key error',
    ],
  },
  {
    version: '6.16.0',
    date: '2026-06-09',
    changes: [
      '🤖 Personal Gemini key now unlocks AI for admins',
      '🕐 Activity list shows last-login time',
    ],
  },
  {
    version: '6.15.0',
    date: '2026-06-08',
    changes: [
      '🔑 Personal Gemini key, saved per device',
      '🔮 Single-game rebuy record opens that game',
      '📊 Rebuy leaders show a per-game breakdown',
      '🏷 Clearer Hebrew labels on records',
      '🧾 Records card shows the active filter',
      '🗓 Game summary date now shows the year',
    ],
  },
  {
    version: '6.14.2',
    date: '2026-06-08',
    changes: [
      '🩹 Fix rare "loading stuck" screen on slow connections',
    ],
  },
  {
    version: '6.14.1',
    date: '2026-06-08',
    changes: [
      '📱 Schedule defaults fit a tidy 2×2 on mobile',
    ],
  },
  {
    version: '6.14.0',
    date: '2026-06-08',
    changes: [
      '🪑 A regular\'s "maybe" holds their seat from guests',
      '⚙️ Set the maybe-hold time per poll and as default',
      '📈 Global stats now show weekly and monthly growth',
      '✨ Cleaner schedule settings layout',
    ],
  },
  {
    version: '6.13.1',
    date: '2026-06-07',
    changes: [
      '🕐 Poll shows the date & time it opened',
    ],
  },
  {
    version: '6.13.0',
    date: '2026-06-07',
    changes: [
      '⏰ Auto-poll now opens exactly on time',
      '🪧 Poll shows who opened it, or auto',
    ],
  },
  {
    version: '6.12.0',
    date: '2026-06-07',
    changes: [
      '🔁 Auto-retry so every player gets an AI forecast',
      '🎙 Voice announcements mix encouragement with the roasts',
      '🔤 Correct Hebrew number gender in voice',
    ],
  },
  {
    version: '6.11.0',
    date: '2026-06-07',
    changes: [
      '🗣 Better pronunciation of player names',
    ],
  },
  {
    version: '6.10.0',
    date: '2026-06-07',
    changes: [
      '📊 Profit gap to the player above',
      '🎛 Toggle to show/hide the gap',
      '🐛 Accurate rank-movement arrows',
      '📐 Fixed dropdown alignment in RTL',
      '🔧 Clearer rank-movement arrow',
    ],
  },
  {
    version: '6.9.2',
    date: '2026-06-03',
    changes: [
      '🧭 Waze opens the app, not the web page',
      '📱 Reliable navigation from the home-screen app',
    ],
  },
  {
    version: '6.9.1',
    date: '2026-06-03',
    changes: [
      '✨ Cleaner Waze + arrival-details pills on game cards',
      '📐 Better spacing on the upcoming-game card',
    ],
  },
  {
    version: '6.9.0',
    date: '2026-06-03',
    changes: [
      '📍 Save an exact address per location',
      '🧭 Tap a game location to navigate with Waze',
      '🔑 Arrival details per location (floor, code)',
      '🔍 Recent sends: recipient name + body (super admin)',
    ],
  },
  {
    version: '6.8.11',
    date: '2026-05-31',
    changes: [
      '🛡 Permanent fix for "0 players" completed games',
      '🐛 Connection errors surface as toast, sync auto-retries',
      '🏆 Top 10 record months on Stats screen',
    ],
  },
  {
    version: '6.8.10',
    date: '2026-05-24',
    changes: [
      '🛡 Auto-open poll skips when an open poll exists',
      '🐛 Fixed mount race opening duplicate auto-poll',
    ],
  },
  {
    version: '6.8.9',
    date: '2026-05-23',
    changes: [
      '🔒 Email-kind toggles stick — no more silent resets',
      '📱 Home stat labels wrap on narrow phones',
    ],
  },
  {
    version: '6.8.8',
    date: '2026-05-23',
    changes: [
      '🛠 Fixed "Save failed" toast when completing a game',
    ],
  },
  {
    version: '6.8.7',
    date: '2026-05-21',
    changes: [
      '✉️ Pick exactly which schedule emails to send',
      '🛡️ Auto-open poll: no catch-up blast on first enable',
      '🔇 New poll invites: no duplicate emails from sweep race',
      '🏷 EmailJS card: tighter labels, cleaner caption',
    ],
  },
  {
    version: '6.8.6',
    date: '2026-05-21',
    changes: [
      '🔇 Player swap on full poll — no email re-blast',
    ],
  },
  {
    version: '6.8.5',
    date: '2026-05-21',
    changes: [
      '🔇 Lower poll target silently — no email blast',
      '🔓 Release pin: silent + auto-unlocks voting',
      '🗂 Played-out polls archive even if pin was released',
    ],
  },
  {
    version: '6.8.4',
    date: '2026-05-21',
    changes: [
      '🛡️ Completed games sealed forever — roster wipes impossible',
      '🚫 "Reopen Chip Entry" removed — game over is game over',
      '🔎 Audit log: every status change & delete attempt recorded',
      '📊 Poll edits & pin releases are now silent — no spam',
    ],
  },
  {
    version: '6.8.3',
    date: '2026-05-18',
    changes: [
      '🔧 Confirmed-date banner: hide "opens to all in…" once seats are full',
    ],
  },
  {
    version: '6.8.2',
    date: '2026-05-17',
    changes: [
      '🔧 Stats period & sort chips: same dark popover everywhere',
      '🔧 New game period chip: opens above all overlays',
    ],
  },
  {
    version: '6.8.1',
    date: '2026-05-17',
    changes: [
      '🔧 Dark popover dropdowns: render above all overlays (no more hidden menus)',
    ],
  },
  {
    version: '6.8.0',
    date: '2026-05-17',
    changes: [
      '📊 Stats share screenshots now carry a period/games/active subtitle',
      '📏 Main stats table: ממוצע / מש׳ headers no longer overlap',
      '🎨 Graphs, settings & group management: dark popover selects everywhere',
    ],
  },
  {
    version: '6.7.3',
    date: '2026-05-16',
    changes: [
      '📊 Stats sort/mode dropdowns: same dark popover as period',
    ],
  },
  {
    version: '6.7.2',
    date: '2026-05-16',
    changes: [
      '📅 Stats period dropdown: dark themed popover (no more OS white box on mobile)',
    ],
  },
  {
    version: '6.7.1',
    date: '2026-05-16',
    changes: [
      '🏆 Podium card: same 2-column layout as main stats',
    ],
  },
  {
    version: '6.7.0',
    date: '2026-05-16',
    changes: [
      '🗳️ Poll voter toggle: colored ✓/?/✕ breakdown',
      '📊 Stats period selector: native dropdown across all tables',
      '🎛️ Stats: header chrome unified across 5 tables',
      '🏆 Main stats card: 2-column control layout',
    ],
  },
  {
    version: '6.6.2',
    date: '2026-05-16',
    changes: [
      '🏅 Main stats table now has a title like the other tables',
    ],
  },
  {
    version: '6.6.1',
    date: '2026-05-16',
    changes: [
      '📅 Main stats table: period dropdown now right-aligned like the others',
    ],
  },
  {
    version: '6.6.0',
    date: '2026-05-16',
    changes: [
      '📅 Each stats table can now pick its own period independently',
      '🔄 Default stays "current" — no change unless you opt in',
      '🗳️ Home shows "+N more open polls" when more than one is active',
    ],
  },
  {
    version: '6.5.1',
    date: '2026-05-16',
    changes: [
      '🏁 Avg placement: best/worst now whole numbers, not 4.5',
    ],
  },
  {
    version: '6.5.0',
    date: '2026-05-16',
    changes: [
      '🏁 New "average placement" table on Statistics',
      '📤 All share buttons now say just "שתף"',
      '🔔 Excluded poll dates broadcast push + email',
      '🎯 Home glance: "one seat left" pill on near-full dates',
      '❌ Home glance: excluded dates struck through',
    ],
  },
  {
    version: '6.4.2',
    date: '2026-05-16',
    changes: [
      '📐 Poll tile header no longer wraps to 3 lines on narrow phones',
    ],
  },
  {
    version: '6.4.1',
    date: '2026-05-16',
    changes: [
      '🎯 Chip-count AI no longer falls back to a model that just returns 10',
      '🔁 Primary chip-count model retries once on transient timeouts',
      '📏 Prompt now forbids "default to 10" and admits stacks can be 15+',
      '⚠️ Clear "daily Gemini quota reached" message instead of generic error',
    ],
  },
  {
    version: '6.4.0',
    date: '2026-05-16',
    changes: [
      '🛠️ Backspace clears schedule config inputs cleanly',
      '🔓 Admins can release a locked-in date back to voting',
      '🚫 Admins can exclude dates without losing votes',
      '⏱️ Expansion clock keeps running through mid-poll pins',
    ],
  },
  {
    version: '6.3.1',
    date: '2026-05-16',
    changes: [
      '✏️ Count cells can be cleared to empty before retyping',
      '🎯 AI now self-rates confidence per color (not a constant 80%)',
      '📐 Overall confidence reflects the average, not a weighted hack',
    ],
  },
  {
    version: '6.3.0',
    date: '2026-05-16',
    changes: [
      '✏️ Editable counts on the photo test — fix any wrong number in place',
      '✓ "Save correct count" button stores the photo + truth for prompt tuning',
    ],
  },
  {
    version: '6.2.1',
    date: '2026-05-15',
    changes: [
      '🧹 Drop duplicate observer banner from Settings tab',
    ],
  },
  {
    version: '6.2.0',
    date: '2026-05-15',
    changes: [
      '🛡 Hardened super-admin observer mode — full read-only',
      '🚫 Cache write kill-switch blocks every group write',
      '🤖 AI / TTS / email / push blocked for observers',
      '👁 Global observer banner on every screen',
      '🧱 4 more read RPCs accept super-admin observers',
    ],
  },
  {
    version: '6.1.1',
    date: '2026-05-15',
    changes: [
      '🛡 Fix: super-admin observer wiping group settings',
      '🔧 Settings load now respects super-admin observer mode',
      '🧱 Non-owner admins now see full settings (3 missing fields)',
      '👁 Observer banner explains read-only settings tab',
    ],
  },
  {
    version: '6.1.0',
    date: '2026-05-15',
    changes: [
      '🎚 Mixed-mode toggle on chip-entry screen',
      '🧹 Clean single-mode tiles when mixed mode is off',
      '🏷 Page subtitle shows current counting method',
      '💬 Hint names the active method explicitly',
      '🔁 Reusable ToggleSwitch shared across screens',
    ],
  },
  {
    version: '6.0.0',
    date: '2026-05-15',
    changes: [
      '🎯 Equal-width player tiles in chip counting',
      '🛡 Confirm before chip-mode switch wipes data',
      '📱 Default chip mode visually primary on tile',
      '📝 Clearer player-selector hint copy',
      '🔧 TTS badge auto-clears if voices hang',
    ],
  },
  {
    version: '5.62.8',
    date: '2026-05-15',
    changes: [
      '🩹 Fix: phantom horizontal scroll on podium card',
    ],
  },
  {
    version: '5.62.7',
    date: '2026-05-15',
    changes: [
      '🩹 Fix: vertical scroll restored on iPhone',
      '🛠 overflow-x: clip instead of hidden on html/body',
    ],
  },
  {
    version: '5.62.6',
    date: '2026-05-15',
    changes: [
      '⚡ Quick-total chip entry: tap player to enter ONE total chip count',
      '🔀 Per-player mode switch between color-by-color and total entry',
      '⚙️ Group default mode in Settings → Chips',
    ],
  },
  {
    version: '5.62.5',
    date: '2026-05-15',
    changes: [
      '🎯 Chip count fix: disabled Gemini thinking tokens that were truncating JSON mid-response',
      '⬆️ Raised photo response token budget so counts can\'t be cut off',
    ],
  },
  {
    version: '5.62.4',
    date: '2026-05-15',
    changes: [
      '📊 Chip-count telemetry: every photo attempt now logs to a debug table',
      '🔍 Diagnostics include raw AI response, salvage strategy, and timing',
    ],
  },
  {
    version: '5.62.3',
    date: '2026-05-15',
    changes: [
      '🩹 Chip-count parser: 5-strategy salvager (JSON, fences, regex, plain text)',
      '🔍 Photo errors now show the raw AI response so we can see what went wrong',
      '✂️ Simpler chip-count prompt — removed confusing <integer> placeholder',
    ],
  },
  {
    version: '5.62.2',
    date: '2026-05-15',
    changes: [
      '🧹 Retired chip-count feedback dashboard (no longer wired to tuning)',
      '🧹 Removed misleading "submit feedback" button on photo test card',
      '🧹 Silent live-game feedback writes also gone (data had no consumer)',
    ],
  },
  {
    version: '5.62.1',
    date: '2026-05-15',
    changes: [
      '🩹 Hotfix: chip-count parser tolerates markdown-wrapped AI replies',
      '🏅 Trivia: affirm when count champion is also the rate champion',
      '🔇 Trivia: hide "best win rate" card when it echoes "most wins"',
    ],
  },
  {
    version: '5.62.0',
    date: '2026-05-15',
    changes: [
      '📷 Chip photo counter rewritten — whole-photo single AI call',
      '🚫 Retired fragile client-side stack detector (was missing stacks)',
      '🎯 Selfies sent as labelled reference images to the AI',
      '⚡ Faster: one API call instead of N+1 per photo',
      '🧹 Removed dormant "Tune AI" button (architecture made it redundant)',
      '🖼 Cleaner chip-row layout (selfie + clear merged into one cell)',
      '✨ Auto-enhance new chip selfies (tighter crop + contrast boost)',
      '🏆 Trivia win/2nd/3rd cards now surface % rate alongside count',
      '👑 New "About You" cards — your rank on each place leaderboard',
      '🤜 H2H king card now names tied opponents too',
      '📊 New "Podium Rate" table in Statistics',
      '📈 Graphs H2H/Impact now include allowlisted regulars',
      '🎯 Trivia avoids re-asking about the same player back-to-back',
      '👆 Bigger tap targets on fact-card chevrons + share button',
      '🔄 Updated Gemini model names (preview → stable)',
    ],
  },
  {
    version: '5.61.1',
    date: '2026-05-15',
    changes: [
      '🔇 Vote changes no longer trigger emails (push only)',
      '🩹 Server-side emails now counted in EmailJS usage card',
      '🎯 Resynced usage card to EmailJS dashboard',
    ],
  },
  {
    version: '5.61.0',
    date: '2026-05-15',
    changes: [
      '🛡 Fixed weekend roster wipes (recurring 3 weekends in a row)',
      '🔒 DB now blocks reverting completed games to live',
      '⚡ Live Game opens instantly (TTS prepares in background)',
      '🎙️ Subtle "preparing voices" badge on Live Game header',
    ],
  },
  {
    version: '5.60.14',
    date: '2026-05-15',
    changes: [
      '🎯 Chip counting now matches via your configured swatch color',
      '🧹 Retired the unreliable selfie color extraction',
      '📷 Selfies still used as the LLM reference image (their real value)',
      '🛟 Robust mapping regardless of photo lighting / framing',
    ],
  },
  {
    version: '5.60.13',
    date: '2026-05-15',
    changes: [
      '🐛 Photo chip-counting: fixed grey/beige selfie hex bug',
      '🎨 Selfie color now sampled from chip body, not center inlay',
      '🔄 Auto-recompute existing selfie hexes (no need to retake)',
      '🛡 Defensive fallback to swatch color if selfie hex is bad',
    ],
  },
  {
    version: '5.60.12',
    date: '2026-05-14',
    changes: [
      '🔑 Photo capture now shows "set a key" hint in chip entry',
      '🧭 Members in no-key groups see proper guidance, not stale "wait" text',
      '✂️ Slimmer one-line localhost dev notice',
    ],
  },
  {
    version: '5.60.11',
    date: '2026-05-13',
    changes: [
      '🛠️ Friendly notice when AI proxy isn\'t deployed (localhost dev)',
      '🚫 Killed raw "ALL_MODELS_FAILED: Status 404" red banners',
      '⚡ AI calls short-circuit after first 404 (no wasted retries)',
    ],
  },
  {
    version: '5.60.10',
    date: '2026-05-13',
    changes: [
      '🐛 Forecast no-key now skips static — was hitting fake rate-limit countdown',
      '🔇 Hide Insights button when no Gemini key (was silent no-op)',
      '🔁 Forecast modal now shows the no-key notice inside it',
      '🎨 Comic regenerate button hidden when key removed',
    ],
  },
  {
    version: '5.60.9',
    date: '2026-05-13',
    changes: [
      '🗑️ Delete Group now actually deletes the group',
      '🛡️ Bulk-delete guards relaxed only for verified owner',
      '⚠️ Destructive-action errors now appear inside the modal',
    ],
  },
  {
    version: '5.60.8',
    date: '2026-05-13',
    changes: [
      '📝 No-key notices now explain what each feature unlocks',
      '🎯 Training, chronicle, comic also routed to friendly notice',
      '⚡ All training paths fail fast on missing key',
    ],
  },
  {
    version: '5.60.7',
    date: '2026-05-13',
    changes: [
      '🤝 No-AI-key now shows friendly notice, not red error',
      '⚡ Skip retries when server says key is missing',
    ],
  },
  {
    version: '5.60.6',
    date: '2026-05-13',
    changes: [
      '🔁 Reverted numpad running-total strip (was misreading profit as error)',
      '🐛 Chip-gap banner now refreshes if you edit counts after first tap',
    ],
  },
  {
    version: '5.60.5',
    date: '2026-05-13',
    changes: [
      '⚠️ Warning before chip-gap is silently distributed',
      '📷 Low-confidence photo result asks before applying',
      '🧪 Test card merges same-color stacks into one row',
    ],
  },
  {
    version: '5.60.4',
    date: '2026-05-13',
    changes: [
      '💬 Friendly notice everywhere AI is off — tap to fix',
      '🗣 Live game shows pill when voice announcements are off',
      '🔮 Forecast row warns when only static is available',
      '📈 Graph insights card explains missing key',
    ],
  },
  {
    version: '5.60.3',
    date: '2026-05-13',
    changes: [
      '🛡 Each group must use its own Gemini / ElevenLabs key',
      '🔒 Closed leak: new groups no longer share platform key',
      '🚪 AI features now hide cleanly when key is missing',
    ],
  },
  {
    version: '5.60.2',
    date: '2026-05-13',
    changes: [
      '🎯 Photo chip-count sums multi-stacks of same color',
      '📷 Tip fixed: one tall stack per color (was telling you to split)',
      '✏️ Cleaner Hebrew in photo instructions',
    ],
  },
  {
    version: '5.60.1',
    date: '2026-05-13',
    changes: [
      '📷 Chip-count photo button now reachable from numpad',
      '🔁 Chip card +/− buttons reordered for RTL',
      '⬅ Numpad next-arrow now matches RTL direction',
    ],
  },
  {
    version: '5.60.0',
    date: '2026-05-13',
    changes: [
      '🗳 Schedule moved to its own home, not buried in Settings',
      '🏠 Single-date polls show rich preview on home',
      '🎯 Card auto-celebrates when all seats fill',
      '🧭 Smart empty-state shows next auto-poll date',
      '✏️ Members get amber nudge until they vote',
      '🔗 All vote deep-links updated — emails, push, OAuth',
    ],
  },
  {
    version: '5.59.2',
    date: '2026-05-13',
    changes: [
      '📅 Fixed: schedule emails showed wrong weekday (Thursday rendered as Friday)',
      '🌐 Hebrew weekday now computed in UTC, immune to Edge runtime timezone shifts',
    ],
  },
  {
    version: '5.59.1',
    date: '2026-05-12',
    changes: [
      '🔔 Fixed: schedule push & email silently failing on protected deploys',
      '🛠 Worker now self-calls via the production alias, never the SSO-walled deployment URL',
      '🪪 Added optional Vercel Protection Bypass header for staging/preview tests',
    ],
  },
  {
    version: '5.59.0',
    date: '2026-05-10',
    changes: [
      '📷 Chip counting rebuilt: per-stack with multi-method voting',
      '🎨 New: chip selfies for accurate color matching',
      '🔍 New: detection overlay shows boxes + per-stack reasoning',
      '🛟 Total-value sanity check fixes single-chip miscounts',
      '↻ "Clear AI suggestions" link to abandon photo result',
      '📊 Dashboard: pipeline-health KPIs (agreement, signal, WB)',
      '🛡 Fixed inverted under/over bias label on dashboard + tuner',
      '⚡ Dropped Pro model that was failing on free tier',
      '🎯 Trivia: "all" mode count now matches group + players math',
      '✨ Cleaner number inputs (no spinner arrows)',
    ],
  },
  {
    version: '5.58.0',
    date: '2026-05-10',
    changes: [
      '🃏 Admins can test photo chip counting',
      '📊 Accuracy dashboard visible to admin co-testers',
      '🔒 Tune & revert stay owner-only',
      '🗑 Super-admin can delete bad trivia questions',
      '↩ Deleted trivia questions restorable from inbox',
      '📊 Trivia leaderboard sorts by accuracy first',
      '🧹 Removed redundant "My stats" card',
      '🎭 AI uses player traits less often, less repetitively',
    ],
  },
  {
    version: '5.57.1',
    date: '2026-05-10',
    changes: [
      '🛡 Trivia 0/10 anomaly never persists',
      '🧹 Cleared Lior\u2019s polluted trivia history',
      '⚠ Friendly notice shown if a session is rejected',
    ],
  },
  {
    version: '5.57.0',
    date: '2026-05-10',
    changes: [
      '🛡 Auto-rollback if a tuning hurts accuracy',
      '⚠ Banner explains why + how to retry',
      '🎯 Baseline tracked at apply, checked after 5 saves',
    ],
  },
  {
    version: '5.56.0',
    date: '2026-05-10',
    changes: [
      '🔧 Tune button: AI updates its own counting prompt',
      '↩ Revert to default in one click',
      '🚀 No code change or redeploy needed',
    ],
  },
  {
    version: '5.55.0',
    date: '2026-05-10',
    changes: [
      '🎯 Settings: chip-counting accuracy dashboard',
      '📊 Per-color + over-time error charts',
      '🔧 Counter toward the upcoming tune button',
    ],
  },
  {
    version: '5.54.0',
    date: '2026-05-10',
    changes: [
      '🃏 Test card: type real counts and send feedback',
      '💾 Every test save logs to chip_count_feedback',
      '🎯 Tune AI accuracy without a real game',
    ],
  },
  {
    version: '5.53.0',
    date: '2026-05-10',
    changes: [
      '🎯 Chip photo: Pro model + 3-shot consensus',
      '🔍 Computed confidence cap 90%, anti-undercount prompting',
      '💡 Photo tips collapsible in capture modal',
      '🛠 Feedback loop: silent diff capture on Done',
      '🔒 Owner opt-in to share photos for tuning',
      '🚩 Trivia report shows label not just flag',
      '🎲 Trivia: wider number-guess distractors',
    ],
  },
  {
    version: '5.52.0',
    date: '2026-05-10',
    changes: [
      '🌍 Group mode = broad: any topic, all players',
      '🙋 עליי mode = personal: questions about you',
      '🎲 Mixed = 50/50 broad + personal per question',
      '🔢 Pool counts updated to reflect new semantics',
    ],
  },
  {
    version: '5.51.1',
    date: '2026-05-10',
    changes: [
      '📤 Share trivia leaderboard as PNG via WhatsApp',
    ],
  },
  {
    version: '5.51.0',
    date: '2026-05-10',
    changes: [
      '🎯 Trivia: questions now focus on 20+ game regulars',
      '🪜 Auto-fallback to 10 then 5 games for younger groups',
      '📏 Wider distractor spread — easier to ballpark',
      '🎚 Bucketed range answers (פחות מ- / טווח / ומעלה)',
      '🧮 Used for game count, lifetime profit, totals',
    ],
  },
  {
    version: '5.50.2',
    date: '2026-05-10',
    changes: [
      '🎯 Trivia: lock answer correctness at click time',
      '🛡 Fixes rare 0/10 score bug from stale state',
      '🔍 Diagnostic log on suspicious 0-score sessions',
    ],
  },
  {
    version: '5.50.1',
    date: '2026-05-10',
    changes: [
      '🎮 Trivia cards open landing with 🎲 הכל preselected',
    ],
  },
  {
    version: '5.50.0',
    date: '2026-05-10',
    changes: [
      '📷 Chip photo: Gemini 2.5 Pro + dual-shot consensus',
      '🚦 Real confidence: height + color + total checks',
      '⚠ Wrong-color chip detection per stack',
      '🔍 Per-stack recount hints when AI is unsure',
      '🆕 Brand-new groups see leaderboard preview',
      '🌱 Sparse groups get trivia countdown card',
    ],
  },
  {
    version: '5.49.1',
    date: '2026-05-10',
    changes: [
      '🔧 Fix: webhook now uses correct pg_net schema',
      '🛰 Server-side dispatch verified end-to-end (HTTP 200)',
    ],
  },
  {
    version: '5.49.0',
    date: '2026-05-10',
    changes: [
      '🛰 Notifications now dispatch fully server-side',
      '⏱ pg_net webhook fires within seconds of any event',
      '🔁 pg_cron sweep retries any missed job every minute',
      '🗳 Vote-change pings no longer rely on voter\'s tab',
      '🚩 Trivia reports trigger pushes from the DB',
      '🎯 Training milestones + reports queued like everything else',
      '📣 Reminders survive the admin closing the picker',
    ],
  },
  {
    version: '5.48.0',
    date: '2026-05-10',
    changes: [
      '🩹 Notifications survive actor closing tab',
      '⚙️ DB-triggered notification queue (SQL 061)',
      '🩹 Re-pin + lower target also notify (SQL 062)',
      '🎯 Trivia mini-game launched',
      '🎲 Three modes: group, players, mixed',
      '📊 Trivia leaderboard + reports tab',
      '🏠 Home dashboard refresh',
      '📷 Photo chip-count polish',
    ],
  },
  {
    version: '5.47.2',
    date: '2026-05-09',
    changes: [
      '🩹 Photo button now smart about env-var fallback',
      '📷 Hidden mid-game only when AI truly unavailable',
      '💬 Test card explains both "no key" and "no chips"',
    ],
  },
  {
    version: '5.47.1',
    date: '2026-05-09',
    changes: [
      '🩹 Photo chip-count works without per-group Gemini key',
      '📷 Test button no longer falsely greyed out',
      '💬 Helper text when chips not yet configured',
      '🏠 Lowered "best at venue" threshold to 3 games',
      '🥉 New "always 3rd place" trivia variant',
      '🔢 Integer table sizes in personal facts',
    ],
  },
  {
    version: '5.47.0',
    date: '2026-05-09',
    changes: [
      '📷 Snap-to-count chips from a photo (admin)',
      '🎨 Configurable left-to-right chip color order',
      '🧪 Photo-count test card in Settings → Services',
      '🎯 Per-stack confidence + total reconciliation banner',
      '👤 New "ידעת על עצמך?" personal facts card on Home',
      '🔄 Tab return refreshes polls + players from DB',
      '🩹 Schedule no longer shows stale votes after wake',
      '🩹 Members tab sees new players without reopening app',
      '🎞 Directional slide on rotating fact carousel',
    ],
  },
  {
    version: '5.46.0',
    date: '2026-05-09',
    changes: [
      '🔔 Push fires on new votes too (not only changes)',
      '✉️ "New vote opened" wording in invitation email',
      '🗂 Archived polls show real game status + open the right screen',
      '🚫 "Did not happen" label for polls whose dates lapsed without a game',
      '🏠 Home schedule card: per-date vote glance + "X members voted" stat',
      '👁 Observer mode: schedule card uses neutral title (no fake nudge)',
      '📅 Past-dated polls no longer surface as "active" on Home',
      '🧠 Trivia card: dates on facts, all-time mirrors, training facts',
      '👥 Super admins can view foreign group\'s Members tab (read-only)',
      '🔢 Group tab roster count now matches the Players tab',
      '🃏 Single-tier groups (permanents only) hide two-phase chrome',
      '🎓 Training pool generation bar now shimmers live',
      '🩹 Resolved 10 reported training questions (3 fixed, 7 dismissed)',
      '🛠 DB: dropped stale fetch_group_members_with_email overload',
    ],
  },
  {
    version: '5.45.0',
    date: '2026-05-08',
    changes: [
      '🃏 New-group "what\'s coming" home teaser',
      '🗓 Schedule empty state shows next auto-poll',
      '🔗 Polls auto-link to completed games',
      '📦 Polls archive once their game finishes',
      '⏱ Live session minutes in activity log',
      '🩹 Cleaner schedule + leaderboard empty copy',
    ],
  },
  {
    version: '5.44.6',
    date: '2026-05-08',
    changes: [
      '🛡 Completed games are now permanently safe',
      '🛡 Stale clients can\'t wipe completed rosters',
      '🩹 Restored last night\'s missing roster',
      '🛠 Fixed silent break in delete-game cascade',
    ],
  },
  {
    version: '5.44.5',
    date: '2026-05-07',
    changes: [
      '🩹 Remove duplicate "+" on Add Chip button',
    ],
  },
  {
    version: '5.44.4',
    date: '2026-05-07',
    changes: [
      '🩹 Fix duplicate "— Poker Manager" signature in emails',
    ],
  },
  {
    version: '5.44.3',
    date: '2026-05-07',
    changes: [
      '🩹 Fix garbled broadcast emails (revert HTML wrap)',
      '📧 Hebrew bodies render plain text again, RTL intact',
    ],
  },
  {
    version: '5.44.2',
    date: '2026-05-07',
    changes: [
      '📧 Email tester shows real error reason',
      '📧 Guests get email when poll expands',
      '🎯 No duplicate "המשחק מלא" email after below-target pin',
      '🤐 Skip recruitment email to no-voters on pinned date',
      '🔒 Auto-lock voting when seat target filled',
      '👁 Super-admin cross-group observer mode (foundation)',
    ],
  },
  {
    version: '5.44.1',
    date: '2026-05-07',
    changes: [
      '🔍 Health endpoint surfaces OWNER_GROUP_ID',
      '🔍 Health endpoint surfaces broadcast template + cap',
    ],
  },
  {
    version: '5.44.0',
    date: '2026-05-06',
    changes: [
      '🎯 Email quota uses real billing-cycle window',
      '🛠 Quota config UI-editable (no env vars needed)',
      '🌱 Seed baseline from EmailJS dashboard via UI',
      '🔌 Settings tab "AI" → "Services"',
      '⬆️ Live usage cards moved to top, config below',
      '🚨 Push alerts at 80% / 95% / 100% email quota',
      '🟠 In-app warning banner when quota nearly full',
      '🩹 Localhost: usage card reads Supabase directly',
      '🚩 Training reports push super-admins (no email)',
      '🎓 100-question milestone pings super-admins',
      '🎯 Personal-card milestone pill moved to footer',
      '🏷 Leaderboard names wrap instead of clipping',
      '✍️ Hebrew gendered imperatives for RSVP nudges',
    ],
  },
  {
    version: '5.43.2',
    date: '2026-05-06',
    changes: [
      '🔁 EmailJS /history cross-check (last 7 days)',
      '✓ Usage card shows in-sync vs logger gap',
      '🤝 Self-log validated against EmailJS upstream',
    ],
  },
  {
    version: '5.43.1',
    date: '2026-05-06',
    changes: [
      '🐛 Fixed email log: send was fire-and-forget, never persisted',
      'ℹ️ Usage card shows "logging since" date',
      'ℹ️ Limit labeled "EmailJS Free default" or "from env"',
      '🔗 Direct link to EmailJS dashboard',
    ],
  },
  {
    version: '5.43.0',
    date: '2026-05-06',
    changes: [
      '✂ Vote-change / invite / expand emails dropped — push only',
      '✂ Training-report emails dropped — review in UI',
      '🔔 Vote-alerts toggle relabelled "push only"',
      'ℹ️ Push how-to hint at top of Notifications tab',
      '🏷 Bug-report and broadcast sends tagged in usage card',
    ],
  },
  {
    version: '5.42.0',
    date: '2026-05-06',
    changes: [
      '🔒 Email isolated to deployment owner group',
      '📊 EmailJS usage card (super admin)',
      '📬 Per-kind email send breakdown',
      'ℹ️ One-shot toast when email blocked',
      '🛡 Audit log with masked recipients',
    ],
  },
  {
    version: '5.41.0',
    date: '2026-05-06',
    changes: [
      '📊 Personal card rotates highlights daily',
      '🛡 Big total losses hidden on home card',
      '🎲 Trivia: 7 new fact categories',
      '🏅 Leaderboard now a real table',
      '📈 Leaderboard adds avg + games columns',
      '✅ Leaderboard win% bug fix',
      '🎨 Schedule card colored by status',
      '📍 Location icon on schedule subtitle',
      '✏️ Gender-aware Hebrew verbs everywhere',
      '✉️ Hebrew emails align right-to-left',
      '📝 Copy: שאישרו, מיקום',
      '📱 Mobile: pills wrap below title',
      '📱 Mobile: separator dots stay attached',
    ],
  },
  {
    version: '5.40.0',
    date: '2026-05-06',
    changes: [
      '🏠 Home dashboard rebuilt with one card system',
      '📐 Cards reordered by information hierarchy',
      '📊 Personal card opens your player view',
      '🏅 Leaderboard card opens monthly table',
      '🧠 Training banner unified into dashboard',
      '🚪 Sign-out moved into top header',
      '👁 View-As pill inline with version',
      '🔵 Self-highlight uses blue across app',
      '🎲 Trivia: 12 facts, recency-aware',
      '📱 Stat tiles handle long currency values',
      '✏️ Hebrew grammar fix in trivia',
      '🎨 Skeleton loader matches new dashboard',
    ],
  },
  {
    version: '5.39.1',
    date: '2026-05-05',
    changes: [
      '🩹 Removed duplicate emoji on home cards',
    ],
  },
  {
    version: '5.39.0',
    date: '2026-05-05',
    changes: [
      '🛣 New Game moved to dedicated /new-game route',
      '🏠 Home tab is now pure dashboard',
      '↩ Back button on new-game screen',
      '🧭 Bottom nav: home tab labeled "בית" for all',
      '🔗 ScheduleTab Start-Game deep-links to /new-game',
    ],
  },
  {
    version: '5.38.2',
    date: '2026-05-05',
    changes: [
      '✨ Tap-to-cycle on home trivia card',
      '🎚 Fade transition between trivia facts',
      '🔢 Position indicator (e.g. 2/5)',
    ],
  },
  {
    version: '5.38.1',
    date: '2026-05-05',
    changes: [
      '🩹 Unified chevron glyph across home tab',
      '🩹 CTA arrow flipped to RTL-correct direction',
      '🧹 Removed redundant arrow in training button',
    ],
  },
  {
    version: '5.38.0',
    date: '2026-05-05',
    changes: [
      '🏠 Premium home dashboard for every role',
      '🎯 Schedule card with live countdown',
      '📊 Personal stats hero with count-up',
      '🏆 Last-game recap card',
      '🏅 Monthly leaderboard, top 3',
      '💡 Daily-rotating trivia card',
      '🃏 Admin: Start New Game CTA',
      '🛡 Super-admin View-As pill',
      '📤 Share chooser: distinct labels',
      '📣 New notification: "המשחק מלא"',
      '🛡 SQL 051: target-filled claim slot',
    ],
  },
  {
    version: '5.37.4',
    date: '2026-05-04',
    changes: [
      '📣 Reminder modal includes "אעדכן" voters',
      '🟡 New status badge: סימן "אעדכן"',
      '📧 Email body now covers all reminder cases',
    ],
  },
  {
    version: '5.37.3',
    date: '2026-05-04',
    changes: [
      '🛡 Join-request banner: pick existing player on accept',
      '🎯 Auto-suggests player by email match',
      '🛡 Closes duplicate-player join path',
    ],
  },
  {
    version: '5.37.2',
    date: '2026-05-04',
    changes: [
      '🩹 Auto-poll day picker fits one row on mobile',
    ],
  },
  {
    version: '5.37.1',
    date: '2026-05-04',
    changes: [
      '🚑 Blank-screen watchdog: 10s → 6s',
      '🚑 Up to 3 auto-recovery attempts (was 1)',
      '🚑 "טוען…" overlay at 2.5s for visible feedback',
      '🚑 Final retry UI after exhausted recovery',
    ],
  },
  {
    version: '5.37.0',
    date: '2026-05-04',
    changes: [
      '📣 Send-reminder button on every active poll',
      '🎯 Recipients: registered members missing any date',
      '🟠 Per-row badges: לא הצביע / 1/3',
      '✉️ Email: personal greeting + live state + countdown',
      '✉️ All emails forced RTL via RLM prefix',
      '🧹 Removed legacy poll card variant',
    ],
  },
  {
    version: '5.36.0',
    date: '2026-05-04',
    changes: [
      '🗓 Auto-open weekly poll (configurable day + time)',
      '🗓 One date per configured game-night day',
      '🛠 Reuses target / delay / start time',
      '🔔 Push + email follow Schedule toggles',
      '🛡 New SQL: 050-schedule-auto-create',
    ],
  },
  {
    version: '5.35.9',
    date: '2026-05-03',
    changes: [
      '🎯 Optimal settlement for 7-8 player games',
      '🛠 Recursion threshold: 7 → 8',
      '🛠 Fewer trips per person',
      '🛡 Validated against 12 real games',
      '🛡 Auto-closed games stay locked',
    ],
  },
  {
    version: '5.35.7',
    date: '2026-05-03',
    changes: [
      '🩹 Activity heatmap: chronological column order',
      '🩹 "לילה 0-6" → "אחרי חצות"',
    ],
  },
  {
    version: '5.35.6',
    date: '2026-05-03',
    changes: [
      '🩹 Activity tab: rolling 7-day window',
      '🩹 Labels: "7 ימים אחרונים (נע)"',
    ],
  },
  {
    version: '5.35.5',
    date: '2026-05-03',
    changes: [
      '🩹 Activity dates: collapse same-day range',
      '🩹 Caption: "מיום ראשון" instead of "משבת"',
    ],
  },
  {
    version: '5.35.4',
    date: '2026-05-03',
    changes: [
      '🩹 Weekly window: Sun→Sat',
    ],
  },
  {
    version: '5.35.3',
    date: '2026-05-03',
    changes: [
      '🩹 Activity uses live linked player names',
      '🩹 SQL 049: heal stamped player names',
    ],
  },
  {
    version: '5.35.2',
    date: '2026-05-03',
    changes: [
      '🩹 Realtime DELETE events now reach clients',
      '🛡 SQL 048: REPLICA IDENTITY FULL',
      '🛡 Re-fetch on tab focus',
    ],
  },
  {
    version: '5.35.1',
    date: '2026-05-03',
    changes: [
      '🩹 Heal duplicate Sefi player record',
      '🛡 SQL 046: merge duplicate',
      '🛡 SQL 047: list_linkable_players RPC',
      '🛡 PlayerPicker shows existing players first',
      '🔒 Admins can no longer delete games',
      '🔧 Activity log: "/p/*" → "Poll Link"',
    ],
  },
  {
    version: '5.35.0',
    date: '2026-05-03',
    changes: [
      '🎯 Training "Save AI fix" re-grades old answers',
      '🩹 SQL 044: regrade historical answers',
      '🛡 SQL 045: security/perf hardening',
      '🔧 TTS: drop bad rebuy-count sentences',
      '🩹 Training upload: stop dropping new players',
      '🔧 Surface upload errors in console',
      '🔧 Numpad reads left-to-right on RTL',
      '🔧 Translate default chip color names',
      '📚 Document Supabase MCP in agent docs',
    ],
  },
  {
    version: '5.34.2',
    date: '2026-05-03',
    changes: [
      '🚨 Fix completed-game wipe on group sync',
      '🐛 Local cache no longer authoritative for deletes',
      '🩹 Sync flushes are now upsert-only',
      '🩹 fetchByGameIds paginates >1000 rows',
      '🛡 SQL 043: block bulk deletes server-side',
    ],
  },
  {
    version: '5.34.1',
    date: '2026-05-02',
    changes: [
      '🛠 SQL 042: min-transfer default 20 → 5',
      '🔧 Schedule poll: bulk-cancel proxy votes',
      '🔧 Settings header fits on 280px',
      '🔧 Player rows: cleaner gender glyph',
      '🔧 Compact poll timer phase strings',
      '🔧 Kebab menu via portal (no clipping)',
      '🔧 Hebrew dates use middle-dot separator',
      '🔧 Push tab: deduped subscriber count',
      '🔧 Activity sorted by full timestamp',
    ],
  },
  {
    version: '5.34.0',
    date: '2026-05-02',
    changes: [
      '✅ New compact schedule poll card',
      '🔧 Action strip: ≤3 chips + kebab',
      '🔧 Tighter date tile layout',
      '🔧 Shorter schedule copy across the board',
      '🛠 Restored deleted May-2 confirmed poll',
    ],
  },
  {
    version: '5.33.6',
    date: '2026-05-01',
    changes: [
      '🔧 NumericInput: clear and re-type cleanly',
    ],
  },
  {
    version: '5.33.5',
    date: '2026-05-01',
    changes: [
      '🔧 Activity: no more duplicate user cards',
      '🛡 SQL 041: backfill NULL player_name',
    ],
  },
  {
    version: '5.33.4',
    date: '2026-05-01',
    changes: [
      '✂️ Trimmed WhatsApp share captions',
    ],
  },
  {
    version: '5.33.3',
    date: '2026-04-30',
    changes: [
      '🏷 Added "סיכום:" label above vote pills',
    ],
  },
  {
    version: '5.33.2',
    date: '2026-04-30',
    changes: [
      '📲 PWA install hardened for Edge mobile',
    ],
  },
  {
    version: '5.33.1',
    date: '2026-04-30',
    changes: [
      '🖼 Share image cap raised 1200 → 1900px',
      '🔍 Invitation typography +10–15%',
    ],
  },
  {
    version: '5.33.0',
    date: '2026-04-30',
    changes: [
      '🚑 Bootstrap watchdog auto-heals blank PWA',
      '🧹 Watchdog clears once React renders',
      '🔄 Service worker bumped v3 → v4',
    ],
  },
  {
    version: '5.32.2',
    date: '2026-04-30',
    changes: [
      '🏷 Heading: "השוואה בין תאריכים" → "סיכום הצבעות"',
    ],
  },
  {
    version: '5.32.1',
    date: '2026-04-30',
    changes: [
      '✂️ Removed "בחר" on single-date polls',
    ],
  },
  {
    version: '5.32.0',
    date: '2026-04-30',
    changes: [
      '🔗 Poll share link uses 6-char slug',
      '🛡️ SQL 040: share_slug column + RPC',
      '🛤️ Deep-link route handles both shapes',
    ],
  },
  {
    version: '5.31.4',
    date: '2026-04-30',
    changes: [
      '✂️ Hid duplicate "בחר" on multi-date rows',
    ],
  },
  {
    version: '5.31.3',
    date: '2026-04-30',
    changes: [
      '🔗 Share link: /p/<uuid> short form',
      '🔍 Share-card typography +20%',
    ],
  },
  {
    version: '5.31.2',
    date: '2026-04-30',
    changes: [
      '✂️ Pick button: "בחר" instead of "בחר תאריך"',
    ],
  },
  {
    version: '5.31.1',
    date: '2026-04-30',
    changes: [
      '✂️ Shorter destructive button labels',
    ],
  },
  {
    version: '5.31.0',
    date: '2026-04-30',
    changes: [
      '🔒 New: lock voting on schedule polls',
      '🛡️ SQL 039: voting_lock column + RPC',
      '🎨 Action row: constructive vs destructive split',
      '🌐 New translation keys for lock state',
      '🎨 Vote-count pills: large variant',
      '🌌 DateCompetitionStrip: indigo skin',
    ],
  },
  {
    version: '5.30.3',
    date: '2026-04-30',
    changes: [
      '📤 One share button + chooser when ambiguous',
    ],
  },
  {
    version: '5.30.2',
    date: '2026-04-30',
    changes: [
      '🪗 Per-date voter chips collapse by default',
    ],
  },
  {
    version: '5.30.1',
    date: '2026-04-30',
    changes: [
      '🚧 Comic feature parked behind flag',
    ],
  },
  {
    version: '5.30.0',
    date: '2026-04-30',
    changes: [
      '🗳️ New "Date competition" strip',
      '🎯 Pick / re-pin date flow',
      '📤 Share buttons match user intent',
      '✂️ Multi-date share image compact',
      '🔁 Below-target reverts to voting chrome',
      '🐛 RTL bidi fix on seat counter',
      '🎨 Single percentage-driven palette',
      '🌐 Schedule surfaced in wizard help',
      '🔔 Notification banner shows real title',
      '🔗 Google OAuth preserves full URL',
    ],
  },
  {
    version: '5.29.3',
    date: '2026-04-30',
    changes: [
      '🐛 Payment modal arrow flips in RTL',
    ],
  },
  {
    version: '5.29.2',
    date: '2026-04-30',
    changes: [
      '🎟️ Confirmation hero: stamp layout',
      '👥 Participants pill on right edge',
      'ℹ️ Footnote explaining ranks',
    ],
  },
  {
    version: '5.29.1',
    date: '2026-04-30',
    changes: [
      '🪪 Confirmation card: single screen',
      '📝 Admin note moved up',
      '📊 Table mirrors stats share format',
    ],
  },
  {
    version: '5.29.0',
    date: '2026-04-30',
    changes: [
      '📊 Confirmation card: half-year leaderboard',
      '🔍 Shows overall period rank',
      '📐 Share card: 720 → 900px',
      '🔢 Sign formatting via single LRM',
    ],
  },
  {
    version: '5.28.1',
    date: '2026-04-30',
    changes: [
      '🎫 Removed redundant status pill on share',
      '🔧 Fixed English key leakage on confirmation',
      '📱 Share card: 520 → 720px',
      '🎨 Comic bubbles narrower',
      '🤖 Comic prompt: character-first',
    ],
  },
  {
    version: '5.28.0',
    date: '2026-04-30',
    changes: [
      '🎨 Comic art: Pollinations FLUX, no text leakage',
      '📊 Per-panel progress reporting',
      '💬 Wider speech bubbles',
      '🎫 Boarding-pass: 4 uniform segments',
      '🔧 SQL 035: zero-sum trigger fix',
    ],
  },
  {
    version: '5.27.6',
    date: '2026-04-30',
    changes: [
      '📦 Consolidated multi-agent push (5.27.0–5.27.5)',
    ],
  },
  {
    version: '5.27.5',
    date: '2026-04-30',
    changes: [
      '🎨 Training: weekly count chip → emerald',
    ],
  },
  {
    version: '5.27.4',
    date: '2026-04-30',
    changes: [
      '🎯 Training rows: sort by last session',
    ],
  },
  {
    version: '5.27.3',
    date: '2026-04-30',
    changes: [
      '👤 Activity card: split last-visit vs 30d',
    ],
  },
  {
    version: '5.27.2',
    date: '2026-04-30',
    changes: [
      '🎯 Training rows: show last session date+time',
    ],
  },
  {
    version: '5.27.1',
    date: '2026-04-30',
    changes: [
      '📊 Weekly trend bars: visits, not unique users',
    ],
  },
  {
    version: '5.27.0',
    date: '2026-04-30',
    changes: [
      '🔔 Auto-notify reporter on flag resolve',
      '🤖 AI rationale included in email',
      '📨 Personalized per-reporter emails',
      '🛠️ New trainingReportNotifications helper',
    ],
  },
  {
    version: '5.26.4',
    date: '2026-04-30',
    changes: [
      '🛡️ Multi-device save: omit undefined fields',
      '🐛 Fix: AI summary no longer disappears',
    ],
  },
  {
    version: '5.26.3',
    date: '2026-04-30',
    changes: [
      '🐛 Fix: AI regenerations no longer revert',
      '🚨 Surface sync errors as toasts',
      '🧹 Track per-game pending writes',
    ],
  },
  {
    version: '5.26.2',
    date: '2026-04-30',
    changes: [
      '🩺 Comic errors: collapsible technical details',
      '🔁 Comic art: model alias fallback',
      '📐 Schedule header: title no longer truncates',
    ],
  },
  {
    version: '5.26.1',
    date: '2026-04-29',
    changes: [
      '🎨 Stage-tagged comic errors',
      '🔄 Comic art: multi-model fallback chain',
      '📊 Structured pipeline logging',
      '📐 Schedule header: flex-wrap layout',
    ],
  },
  {
    version: '5.26.0',
    date: '2026-04-29',
    changes: [
      '🎨 New: Game-Night Comic',
      '🖼️ Six auto-picked comic styles',
      '🗄️ SQL 033: comic Storage bucket',
      '🗳️ Polls: delete + edit + vote history',
      '🔔 Polls: vote-change notifications',
      '📲 Vote reminder banner',
      '🔡 Heebo font for comic bubbles',
    ],
  },
  {
    version: '5.25.0',
    date: '2026-04-28',
    changes: [
      '📅 New: Schedule (Next Game) date polls',
      '⚙️ Removed 2-5 date limit on polls',
      '🧭 Settings: moved Schedule tab to end',
      '🗓️ Activity heatmap: date range header',
    ],
  },
  {
    version: '5.24.4',
    date: '2026-04-28',
    changes: [
      '🗓️ Heatmap: highlight today\'s row',
    ],
  },
  {
    version: '5.24.3',
    date: '2026-04-28',
    changes: [
      '🎯 Pool generation aligned with quality scan',
      '✅ AI self-check before returning JSON',
      '🛡 Tighter local validation',
    ],
  },
  {
    version: '5.24.2',
    date: '2026-04-28',
    changes: [
      '⚡ Quality scan: smaller batches',
      '🔄 Prefer stable models',
      '🔁 Retry on 429/503/504',
    ],
  },
  {
    version: '5.24.1',
    date: '2026-04-28',
    changes: [
      '⚡ Pool generation: 6 questions per batch',
      '🔄 Prefer stable models',
      '🔁 Retry on 504',
    ],
  },
  {
    version: '5.24.0',
    date: '2026-04-28',
    changes: [
      '🤖 Pool gen: try all 3 models',
      '🔍 Per-category diagnostics',
      '💬 Restored WhatsApp share in fix preview',
    ],
  },
  {
    version: '5.23.4',
    date: '2026-04-26',
    changes: [
      '📱 Wizard: mobile-first centered layout',
      '📱 Better add-players spacing',
    ],
  },
  {
    version: '5.23.3',
    date: '2026-04-26',
    changes: [
      '📱 Wizard scroll fix on small screens',
    ],
  },
  {
    version: '5.23.2',
    date: '2026-04-26',
    changes: [
      '📱 Live game: aligned rebuy column',
    ],
  },
  {
    version: '5.23.1',
    date: '2026-04-26',
    changes: [
      '📱 Stats mode bar: flex-wrap',
    ],
  },
  {
    version: '5.23.0',
    date: '2026-04-26',
    changes: [
      '✅ Add/remove players during live game',
      '📱 Compact single-line player rows',
      '📱 Player count in summary card',
      '📱 Recent actions collapsed by default',
      '🔧 ROI division-by-zero guard',
      '✅ Wizard improvements',
      '📱 Settings: unified buttons',
      '📊 Stats: reordered mode buttons',
      '🔧 Owner inherits admin permissions',
    ],
  },
  {
    version: '5.22.6',
    date: '2026-04-21',
    changes: [
      '🎨 Split push/email test buttons',
      '🎨 Group info: totals + active since',
      '🎨 Members sorted by role',
      '🎨 Invite code in group info card',
      '🎨 Game flow guide modal',
      '🎨 Settings cleanup',
      '🎨 Buyin value helper text',
      '🃏 Board cards in training reports',
    ],
  },
  {
    version: '5.22.5',
    date: '2026-04-21',
    changes: [
      '🔧 Exclude super admin from activity',
      '🔧 Activity sorted by last login',
      '🔧 Better email notifications',
    ],
  },
  {
    version: '5.22.0',
    date: '2026-04-21',
    changes: [
      '✅ New: report-a-bug Settings tab',
      '✅ Owner emailed on new reports',
      '✅ Super admin sees all groups\' reports',
      '🔧 Activity: accurate session counts',
      '🔧 Activity: today by calendar date',
      '🔧 Activity: owner included',
    ],
  },
  {
    version: '5.21.0',
    date: '2026-04-21',
    changes: [
      'Push: filter by player type',
      'Push: send via Push, Email, or both',
      'Push: self-test button',
      'Push: stale endpoint cleanup',
      'Push API: cleaner result chips',
      'Email: broadcast mode',
      'Fix: player type label mapping',
    ],
  },
  {
    version: '5.20.0',
    date: '2026-04-20',
    changes: [
      'Wizard: chips, invites, summary',
      'Wizard: RTL arrows, skip optional steps',
      'Push: stale subscription recovery',
      'Push tab: cleaned up debug UI',
      'Training: share as image',
      'Game routes: fixed paths',
      'TTS card: super admin only',
    ],
  },
  {
    version: '5.19.0',
    date: '2026-04-20',
    changes: [
      'Training: direct Supabase + realtime',
      'Activity: 2min cooldown',
      'Activity tab: popular screens, training, adoption',
      'Activity: today active names + weekly trend',
      'Super admin: premium dashboard',
      'Super admin: weekly trainers from sessions',
      'Supabase: parallel + scoped refresh',
      'Training pool: in-memory cache',
      'Training writes: only changed rows',
      'Group mgmt: cleaner role layout',
      'SQL 015-018 applied',
    ],
  },
  {
    version: '5.18.0',
    date: '2026-04-20',
    changes: [
      '✨ Premium UI animations',
      '👥 Redesigned members list',
      '🔔 Settlement notifications',
      '🔧 Push: signature + diagnostics fix',
      '📸 Screenshot: freeze animations',
      '🧹 Removed redundant unlink button',
    ],
  },
  {
    version: '5.17.4',
    date: '2026-04-20',
    changes: [
      '👥 Members can see all other members',
      '🔒 Names + roles, not emails',
    ],
  },
  {
    version: '5.17.3',
    date: '2026-04-20',
    changes: [
      '🔔 Push: VAPID + JWK fixes',
      '🎯 Test Push respects selection',
      '📝 Helper text reflects target',
    ],
  },
  {
    version: '5.17.2',
    date: '2026-04-20',
    changes: [
      '🔐 Auth: JWKS for ES256',
      '🔄 Unified auth across API routes',
      '🔑 Robust token refresh',
      '🩺 Added /api/health',
    ],
  },
  {
    version: '5.17.1',
    date: '2026-04-20',
    changes: [
      '🔧 Push: P1363 signature format',
      '📧 Email: EmailJS private key',
      '🗄️ Push: UPDATE RLS policy',
      '✏️ Player traits: comma/space fix',
    ],
  },
  {
    version: '5.17.0',
    date: '2026-04-19',
    changes: [
      '🔔 Real push notifications',
      '📧 Email: Resend → EmailJS',
      '🔧 Service worker + Web Push API',
      '💬 Notification templates',
      '🎯 Recipient picker',
    ],
  },
  {
    version: '5.16.1',
    date: '2026-04-19',
    changes: [
      '🔧 Fix Vercel build: vercel.json',
    ],
  },
  {
    version: '5.16.0',
    date: '2026-04-19',
    changes: [
      '✅ Multi-group support',
      '📦 Full backup & restore',
      '📦 Backup tab in Settings',
      '🌐 i18n audit: 50+ strings',
      '🤖 AI restricted to group owner',
      '🔧 TTS pool auto-cleanup',
      '🔧 Auto game-end backup includes more data',
      '🔧 Vercel toolbar disabled',
    ],
  },
  {
    version: '5.15.1',
    date: '2026-04-19',
    changes: [
      '✅ Cache reset on logout',
      '✅ Preserve player selection on refresh',
      '✅ Hebrew share button',
      '✅ Removed legacy listeners',
    ],
  },
  {
    version: '5.15.0',
    date: '2026-04-19',
    changes: [
      '✅ Permissions: removed viewer role',
      '✅ Super Admin dashboard',
      '✅ New group setup wizard',
      '✅ AI key onboarding',
      '✅ Member read-only on game screens',
      '✅ Per-group training_enabled flag',
      '✅ Removed backup tab (Supabase)',
      '✅ Settlement toggle for participants',
      '✅ Permission hardening',
      '✅ Hebrew localization fixes',
    ],
  },
  {
    version: '5.14.0',
    date: '2026-04-18',
    changes: [
      '✅ Personal player invites',
      '✅ Add member by email',
      '✅ Shareable invite messages',
      '✅ Join supports both code formats',
    ],
  },
  {
    version: '5.13.0',
    date: '2026-04-17',
    changes: [
      '✅ Group Management tab',
      '✅ Per-group API keys',
      '✅ Post-creation invite screen',
      '✅ Self-create player flow',
      '🔧 Owner-aware RPC security',
      '🔧 Player delete guard',
      '🔧 Player linking uniqueness',
      '🔧 Removed memberSync role',
    ],
  },
  {
    version: '5.12.6',
    date: '2026-04-12',
    changes: [
      '🔄 Fix stale training data on flush',
      '🧹 Clear pending buffer on player delete',
      '⏱️ 30min stale-buffer safety',
      '📊 Rebuild progress from remote',
    ],
  },
  {
    version: '5.12.5',
    date: '2026-04-12',
    changes: [
      '🔄 Remote training data is authoritative',
    ],
  },
  {
    version: '5.12.4',
    date: '2026-04-12',
    changes: [
      '🧹 Per-player cloud data management',
      '📊 Insight generation stats',
      '🗑️ Removed hardcoded leaderboard exclusion',
    ],
  },
  {
    version: '5.12.3',
    date: '2026-04-12',
    changes: [
      '🔄 Cloud sync: preserve local-only games',
      '🔑 Authenticated GitHub reads',
      '📋 Shared training fix-format rules',
      '🎯 Admin per-player leaderboard exclusion',
      '📊 getTrainingSessionCounts utility',
      '🗂️ History: stable sort + reload',
      '⚙️ runGeminiTextPrompt: more params',
    ],
  },
  {
    version: '5.12.2',
    date: '2026-04-09',
    changes: [
      '📤 Friends can share published forecasts',
      '🖼️ WebP forecast images',
      '📱 Sequential WhatsApp sharing',
      '⚡ Optimized capture scale',
    ],
  },
  {
    version: '5.12.1',
    date: '2026-04-09',
    changes: [
      '📅 Custom date range in Graphs',
      '🧠 Smarter insight staleness',
      '✨ Always-visible batch insights button',
      '🏷️ Needs-insight badge on rows',
    ],
  },
  {
    version: '5.12.0',
    date: '2026-04-09',
    changes: [
      '📅 Custom date range in Statistics',
      '🎯 Forecast tone/highlight validation',
      '📎 Roster impact in forecast prompts',
      '🃏 Board cards separated from situation',
      '🔧 Shared runGeminiTextPrompt with fallbacks',
      '📊 Direction-correct gets partial credit',
      '🧹 Cleaner pool generation prompt',
      '⚡ Pool fetch: 3.5s timeout',
      '🔇 Neutralized answer support',
    ],
  },
  {
    version: '5.11.5',
    date: '2026-04-06',
    changes: [
      '🎯 Holistic player coaching',
      '📊 Real game stats in AI prompts',
      '🤖 Auto-coaching for eligible players',
      '💬 Personal coach card',
      '📈 Better strongest/weakest insights',
      '🔧 Milestone bundled with session upload',
    ],
  },
  {
    version: '5.11.4',
    date: '2026-04-06',
    changes: [
      '🎨 Training mode buttons: stacked layout',
    ],
  },
  {
    version: '5.11.3',
    date: '2026-04-06',
    changes: [
      '➕ Force expand pool',
      '🔍 Auto quality scan after gen',
      '📊 Pool counts on mode buttons',
      '💬 Richer flag responses',
      '🛡️ Robust AI review error handling',
    ],
  },
  {
    version: '5.11.2',
    date: '2026-04-05',
    changes: [
      '🔍 AI flag report analysis',
      '📊 Shared training analytics',
      '🏠 Home-game reasoning enforced',
      '📝 Richer personal reports',
    ],
  },
  {
    version: '5.11.1',
    date: '2026-04-05',
    changes: [
      '🔧 GitHub Blob API for >1MB files',
      '📋 Milestone teaser in reports',
      '🃏 Hebrew poker terminology enforced',
    ],
  },
  {
    version: '5.11.0',
    date: '2026-04-05',
    changes: [
      '🎯 Player styles + game context in prompts',
      '📝 AI personal training reports',
      '💬 Fun answer reactions',
      '🔄 Identity switch needs admin PIN',
      '🗣️ Game-night summary prompt rewritten',
      '🃏 Inline card coloring + odds categories',
    ],
  },
  {
    version: '5.10.9',
    date: '2026-03-11',
    changes: [
      '🛠️ Training admin cleanup',
      '⬅️ Settlement arrows: ← in RTL',
    ],
  },
  {
    version: '5.10.8',
    date: '2026-03-11',
    changes: [
      '📸 Shared captureAndSplit utility',
      '🚩 Rich flag reports',
      '🛠️ Admin flag management + AI fix',
      '🎯 Near-miss excluded from accuracy',
      '🗣️ Training data in TTS prompts',
      '🃏 Card BiDi fix in RTL',
    ],
  },
  {
    version: '5.10.7',
    date: '2026-03-11',
    changes: [
      '⚡ Reduced GitHub auto-commits',
      '🔄 Pool gen: single upload',
      '⏱️ Training answers: 10min cooldown',
      '📊 Activity logger: 15min cooldown',
    ],
  },
  {
    version: '5.10.6',
    date: '2026-03-11',
    changes: [
      '🔄 Mobile cache: no-cache for all routes',
    ],
  },
  {
    version: '5.10.5',
    date: '2026-03-11',
    changes: [
      '🤖 AI pool review',
      '💾 Partial session save',
      '🪪 Identity by player ID',
      '🎨 Hardcoded dark theme on standings',
      '📊 Top wins respect selected players',
      '🔧 Training banner UI fixes',
    ],
  },
  {
    version: '5.10.4',
    date: '2026-03-11',
    changes: [
      '🚩 Better flagged-question removal',
      '🎯 Near-miss icon: ½ → ~',
    ],
  },
  {
    version: '5.10.3',
    date: '2026-03-11',
    changes: [
      '📸 Image-based training shares',
      '🔄 Rebuild progress from remote',
      '🎯 Near-miss tracking',
      '💰 ₪ context in AI prompts',
      '📋 Training admin generation log',
      '🔧 Forecast / flagged updates immediate',
    ],
  },
  {
    version: '5.10.2',
    date: '2026-03-11',
    changes: [
      '🔄 Fix sync skipping when remote ahead',
    ],
  },
  {
    version: '5.10.1',
    date: '2026-03-11',
    changes: [
      '🎯 Personalized training banner',
      '🛡️ Pool gen: crash recovery',
      '🤖 Pool gen: best model + retry',
      '🔧 Truncated JSON salvage',
      '♾️ Unlimited mode counter',
    ],
  },
  {
    version: '5.10.0',
    date: '2026-03-11',
    changes: [
      '🎯 New: Shared Training (pool-based)',
      '🛠️ Training Admin tab',
      '☁️ Forecast publish auto-syncs',
      '🔄 Cloud forecast authoritative',
      '💱 Removed ₪ symbol',
    ],
  },
  {
    version: '5.9.8',
    date: '2026-03-11',
    changes: [
      '🔄 Forecast refresh keeps context',
      '📍 Location saved with pending forecast',
    ],
  },
  {
    version: '5.9.7',
    date: '2026-03-11',
    changes: [
      '🧪 Smart global insights',
      '🔮 Forecast card redesign',
      '📢 Unpublished visible to admin',
      '📊 Exact win counts',
      '🎯 Dynamic veteran threshold',
    ],
  },
  {
    version: '5.9.6',
    date: '2026-03-11',
    changes: [
      '📱 Mobile-friendly insight layout',
      '🔤 Larger insight text',
      '🎨 Key Insights section header',
    ],
  },
  {
    version: '5.9.5',
    date: '2026-03-11',
    changes: [
      '🧪 Enriched Chemistry insights',
      '🔍 Key Insights headline section',
      '🎯 Every player shows insight',
      '🧹 Removed duplicate summary layer',
    ],
  },
  {
    version: '5.9.4',
    date: '2026-03-30',
    changes: [
      '✨ Settlement UX improvements',
      '📱 History/stats polish',
    ],
  },
  {
    version: '5.9.3',
    date: '2026-03-26',
    changes: [
      '🔄 Merged latest improvements',
    ],
  },
  {
    version: '5.9.2',
    date: '2026-03-25',
    changes: [
      '📅 Monthly summary on month\'s last game',
      '🚫 Date-based blocked transfers',
      '📊 Combo history hidden if 1 shared game',
      '💬 ElevenLabs test text minimized',
      '🗑️ Delete TTS game entries',
      '📱 Activity log: meaningful sessions only',
    ],
  },
  {
    version: '5.9.1',
    date: '2026-03-11',
    changes: [
      '⚡ TTS latency optimization',
      '🗑️ Delete individual activity records',
      '🗑️ Delete individual TTS entries',
      '📱 Activity log text-wrap fix',
    ],
  },
  {
    version: '5.9.0',
    date: '2026-03-11',
    changes: [
      '🎙️ TTS prioritizes dynamic stats',
      '📅 Period markers use next game night',
      '🔇 Removed auto-announce timer',
    ],
  },
  {
    version: '5.8.9',
    date: '2026-03-11',
    changes: [
      '💸 Settlement: blocked transfers',
    ],
  },
  {
    version: '5.8.8',
    date: '2026-03-11',
    changes: [
      '☁️ Pending forecast cloud sync',
      '📊 Combo history dedup',
      '🌐 Hebrew graph period labels',
      '🎮 Larger live game buttons',
      '📱 Activity device cleanup',
    ],
  },
  {
    version: '5.8.7',
    date: '2026-03-19',
    changes: [
      '📋 Game summary cleanup',
    ],
  },
  {
    version: '5.8.6',
    date: '2026-03-19',
    changes: [
      '🔊 TTS engine major upgrade',
      '⚙️ Settings TTS panel',
      '🎮 Live game TTS refinements',
    ],
  },
  {
    version: '5.8.5',
    date: '2026-03-19',
    changes: [
      '🔊 Edge TTS for Hebrew',
      '⚙️ Settings overhaul',
      '🎮 Live game cleanup',
      '📊 Stats/graphs minor fixes',
    ],
  },
  {
    version: '5.8.4',
    date: '2026-03-18',
    changes: [
      '🤖 Background AI summaries',
      '📊 AI usage tracker enhancements',
      '🔊 TTS reliability fixes',
      '🎮 Live game / summary polish',
      '📝 Documented dev port 3000',
    ],
  },
  {
    version: '5.8.3',
    date: '2026-03-18',
    changes: [
      '📊 New: AI usage tracker',
      '⚙️ AI usage dashboard',
    ],
  },
  {
    version: '5.8.2',
    date: '2026-03-18',
    changes: [
      '🔧 Storage / AI / UI refinements',
    ],
  },
  {
    version: '5.8.1',
    date: '2026-03-18',
    changes: [
      '🎙️ Hebrew ordinals + richer announcements',
      '🏆 Once-per-session record announcements',
      '⏱️ AI progress bar component',
      '🎭 Player traits + gender Hebrew',
      '📊 2026 stats scoping for TTS',
      '🔧 Model display names + timing',
    ],
  },
  {
    version: '5.8.0',
    date: '2026-03-17',
    changes: [
      '🎙️ AI TTS pool',
      '🎭 Player traits system',
      '🏆 Rebuy records tracking',
      '📣 Social actions',
      '🎪 Awards ceremony',
      '🔄 Cursor rules → .mdc',
    ],
  },
  {
    version: '5.7.3',
    date: '2026-03-16',
    changes: [
      '🔍 Device fingerprinting',
      '📱 Activity log: device-grouped view',
    ],
  },
  {
    version: '5.7.2',
    date: '2026-03-16',
    changes: [
      '🏠 Refined location insights',
    ],
  },
  {
    version: '5.7.1',
    date: '2026-03-16',
    changes: [
      '🏠 Location insights',
      '🤝 Combo history polish',
      '📍 Locations in summary AI',
    ],
  },
  {
    version: '5.7.0',
    date: '2026-03-16',
    changes: [
      '📊 AI graph insights',
      '🤝 Combo history',
      '📱 Activity logger',
      '🎯 Unified surprise system',
      '📄 Forecast pages: 4 players each',
      '💬 Better H2H storylines',
      '📋 Game summary: deep-link sections',
      '🔊 TTS only at game end',
    ],
  },
  {
    version: '5.6.0',
    date: '2026-03-15',
    changes: [
      '📖 Player chronicles',
      '🏷️ Period markers',
      '🎭 Pre-game teaser',
      '🏆 Milestones engine refactor',
      '🤖 Gemini cascade updated',
      '📊 Stats: chronicle sharing',
      '🎮 Location + period selectors',
      '📜 Summary deep-linking',
    ],
  },
  {
    version: '5.5.3',
    date: '2026-03-13',
    changes: [
      '⚠️ AI summary error handling',
      '📜 History button polish',
    ],
  },
  {
    version: '5.5.2',
    date: '2026-03-13',
    changes: [
      '🔄 Regenerate AI summary button',
      '🔮 Robust forecast algorithm',
      '📜 History UI enhancements',
    ],
  },
  {
    version: '5.5.1',
    date: '2026-03-13',
    changes: [
      '🔊 TTS module + Hebrew numbers',
      '🧮 Optimized settlement algorithm',
      '🎙️ Fix truncated AI summaries',
      '📉 Graphs/stats cleanup',
      '🎮 LiveGame uses shared TTS',
    ],
  },
  {
    version: '5.5.0',
    date: '2026-03-13',
    changes: [
      '🤖 AI game-night summary',
      '📊 Half-year standings',
      '☁️ Restore from cloud backup',
      '🔮 Simplified forecast',
      '⚡ Smart deploy: skip data syncs',
      '💾 Training sync every 3 days',
    ],
  },
  {
    version: '5.4.2',
    date: '2026-03-12',
    changes: [
      '🔄 Training UI polish',
    ],
  },
  {
    version: '5.4.1',
    date: '2026-03-11',
    changes: [
      '⚡ Quick Training mode',
      '🗺️ Table position map',
      '🇮🇱 Full Hebrew localization',
      '🃏 Card validation',
      '📝 Stricter card-context prompt',
    ],
  },
  {
    version: '5.4.0',
    date: '2026-03-11',
    changes: [
      '🎯 New: Poker Training',
      '🧠 24 scenario categories',
      '📊 Progress tracking + insights',
      '☁️ GitHub cloud sync',
      '🔧 Backup type fix',
      '🧹 Settings cleanup',
    ],
  },
  {
    version: '5.2.6',
    date: '2026-02-26',
    changes: [
      '🐛 Fix Insights blank screen',
      '🔊 Reuse AudioContext for rebuy sound',
      '🎤 80+ new rebuy voice messages',
      '🖥️ Fix dropdowns on PC',
      '🎨 Redesign Impact cards',
      '🎭 Redesign "Moments of the Night"',
      '🧹 Remove arrows from impact badges',
    ],
  },
  {
    version: '5.2.0',
    date: '2026-02-26',
    changes: [
      '🎙️ TTS: winner & loser at game end',
      '📊 Pot milestone TTS',
      '🏆 Last man standing',
      '🎯 Personalized rebuy messages',
      '📋 Highlights redesign: 10 lines',
      '🔥 Streaks 4+ only',
      '🎯 Upsets merged',
      '👑 Rebuy King: 5+ buyins',
      '🧹 Lint cleanup',
    ],
  },
  {
    version: '5.1.0',
    date: '2026-02-05',
    changes: [
      '🎭 Highlights match assigned angle',
      '📊 Stat-card label clarity',
      '🚫 Stronger no-negative rule',
      '🎯 "מוביל" only for #1',
      '⚡ Surprise only at +40₪',
      '🔙 Comeback: 30 → 20 days',
    ],
  },
  {
    version: '5.0.0',
    date: '2026-02-05',
    changes: [
      '🤖 AI forecast: complete overhaul',
      '📝 Rich Hebrew prompt with examples',
      '🎭 Unique angle per player',
      '⚡ Quality-first model order',
      '🎨 Higher creativity settings',
      '🧹 Removed 300+ template lines',
      '🛡️ Fallback sentence',
      '✅ Code-generated highlights kept',
    ],
  },
  {
    version: '4.63.0',
    date: '2026-02-05',
    changes: [
      '📊 Every sentence has 2-3 stats',
      '🎯 Filter prefers stat-rich sentences',
      '🚫 Removed generic fillers',
      '🔗 Forecast correlation expanded',
    ],
  },
  {
    version: '4.61.0',
    date: '2026-02-05',
    changes: [
      '🔗 Sentence tone matches prediction',
      '🚫 No redundant forecast number',
      '✅ Tested on 8 real players',
      '📊 99% pass rate',
    ],
  },
  {
    version: '4.60.0',
    date: '2026-02-05',
    changes: [
      '💪 Encouraging tone',
      '🚫 No negative records',
      '🎯 Smart conditionals',
      '😊 Adult humor',
      '📊 99% quality pass',
    ],
  },
  {
    version: '4.59.0',
    date: '2026-02-05',
    changes: [
      '🎰 10-26 sentence options per player',
      '📊 100% factual stats',
      '🔥 New sentence types',
      '♀️ Gender-correct Hebrew',
      '✨ Unique per-player highlights',
      '🎯 AI predicts profit only',
    ],
  },
  {
    version: '4.58.0',
    date: '2026-02-05',
    changes: [
      '📊 Sentences include statistics',
      '🎯 Highlights show numbers',
      '📈 Context-aware sentences',
      '🔢 Real numeric examples',
    ],
  },
  {
    version: '4.48.0',
    date: '2026-02-05',
    changes: [
      '⏪ Restored v4.43.9 prompt',
      '🗑️ Removed experimental code',
      '✅ Back to AI-generated content',
    ],
  },
  {
    version: '4.46.0',
    date: '2026-02-05',
    changes: [
      '🎨 Clean prompt + few-shot examples',
      '✨ Creative AI output',
      '📊 Clear data format',
      '🌡️ Temperature 0.9',
      '💾 Backup of v4.43.9',
    ],
  },
  {
    version: '4.45.0',
    date: '2026-02-05',
    changes: [
      '🏗️ 100% code-generated sentences',
      '✨ 7 unique patterns',
      '🎯 Facts in code, not AI',
      '🚀 Faster, simpler prompt',
    ],
  },
  {
    version: '4.44.3',
    date: '2026-02-05',
    changes: [
      '🇮🇱 Hebrew: WON/LOST → רווח/הפסד',
      '✅ Pre-built highlight + sentence',
      '🎨 7 unique patterns',
      '📝 AI just polishes',
    ],
  },
  {
    version: '4.44.2',
    date: '2026-02-05',
    changes: [
      '🐛 Switch instead of arrow array',
      '✅ Safer pattern selection',
      '🔧 Null safety for periodGames',
    ],
  },
  {
    version: '4.44.1',
    date: '2026-02-05',
    changes: [
      '🎨 Code generates patterns by index',
      '✅ AI just polishes',
      '📝 Unique opening per player',
      '🔧 Sentences built in code',
    ],
  },
  {
    version: '4.44.0',
    date: '2026-02-05',
    changes: [
      '🔧 Pre-computed fact sheets',
      '✅ Ranking phrase pre-built',
      '📝 Simplified prompt',
      '🎯 Temperature 0.7',
    ],
  },
  {
    version: '4.43.11',
    date: '2026-02-22',
    changes: [
      '🎰 Rebuy Stats table in Statistics',
      '🔢 Sentences match announced count',
      '🗑️ Removed redundant rebuy lines',
    ],
  },
  {
    version: '4.43.10',
    date: '2026-02-05',
    changes: [
      '🔧 Temperature 0.95 → 0.9',
      '✅ Highlight + sentence must match',
      '🚫 Use only data facts',
    ],
  },
  {
    version: '4.43.9',
    date: '2026-02-05',
    changes: [
      '🎲 Random seed + player order',
      '🔥 Temperature 0.85 → 0.95',
      '✅ Truly different each run',
    ],
  },
  {
    version: '4.43.8',
    date: '2026-02-05',
    changes: [
      '🚨 Each sentence: different opener',
      '✍️ Explicit opening patterns',
      '🎨 Stronger variety enforcement',
    ],
  },
  {
    version: '4.43.7',
    date: '2026-02-05',
    changes: [
      '🔧 Single game: "במשחק היחיד"',
      '🔢 Whole numbers only',
      '📈 Trend must show comparison',
    ],
  },
  {
    version: '4.43.6',
    date: '2026-02-05',
    changes: [
      '🎨 7 different opening patterns',
      '🎲 Temperature 0.6 → 0.85',
      '✅ Positive prompt instructions',
    ],
  },
  {
    version: '4.43.5',
    date: '2026-02-05',
    changes: [
      '🔧 Use GLOBAL half-year ranking',
      '✅ Among all active players',
      '✅ Shows total active count',
      '✅ Falls back to tonight\'s players',
    ],
  },
  {
    version: '4.43.4',
    date: '2026-02-05',
    changes: [
      '🔧 Use current period (H1/H2)',
      '✅ Falls back to previous half',
      '✅ Period label per player',
      '✅ Marks "(מתקופה קודמת)"',
    ],
  },
  {
    version: '4.43.3',
    date: '2026-02-05',
    changes: [
      '🔧 "Recent" = current year',
      '✅ AI uses 2026 only',
      '✅ Player data: full year',
      '✅ Suggestion uses current year',
    ],
  },
  {
    version: '4.43.2',
    date: '2026-02-05',
    changes: [
      '📊 Forecast: ±50-150₪ typical',
      '✅ Amplified 2.5x',
      '✅ Min ±25₪',
      '🎲 Surprise: bad history + good form',
      '✅ Surprise = positive prediction',
    ],
  },
  {
    version: '4.43.0',
    date: '2026-02-05',
    changes: [
      '🔄 Complete prompt rewrite — Hebrew-first',
      '📈 Trend analysis prioritized',
      '✅ Concise Hebrew player data',
      '✅ Clear tone-matching rules',
      '✅ "השחקנים" not "הלילה"',
      '❌ Removed redundant rules',
    ],
  },
  {
    version: '4.42.5',
    date: '2026-02-05',
    changes: [
      '📈 Added trend analysis',
      '✅ IMPROVING / DECLINING flags',
      '✅ Recent + all-time avg',
      '✅ AI mentions trend contrasts',
    ],
  },
  {
    version: '4.42.4',
    date: '2026-02-05',
    changes: [
      '🔧 Enforced 3-way alignment',
      '✅ Explicit alignment table',
      '✅ Forbidden combinations',
      '✅ Surprise must be positive',
      '✅ Verification checklist',
    ],
  },
  {
    version: '4.42.3',
    date: '2026-02-05',
    changes: [
      '🔧 Restored critical prompt rules',
      '✅ "Don\'t mention profit" restored',
      '✅ Tone/profit correlation',
      '✅ Current ranking emphasized',
      '✅ Cleaner data hierarchy',
      '❌ No more big-loss highlights',
    ],
  },
  {
    version: '4.42.2',
    date: '2026-02-05',
    changes: [
      '✅ Comeback players mentioned',
      'Prompt 60% shorter',
      'Player data more compact',
    ],
  },
  {
    version: '4.41.5',
    date: '2026-02-05',
    changes: [
      '✅ "/משחק" → "למשחק" (grammar)',
      'Applied to all milestone descriptions',
    ],
  },
  {
    version: '4.41.4',
    date: '2026-02-05',
    changes: [
      '✅ Fixed "2026 מתחילה" timing',
      'Only in January with 0-1 games',
      'Added "Early Year Leader"',
    ],
  },
  {
    version: '4.41.3',
    date: '2026-02-05',
    changes: [
      '✅ Forecast tone matches prediction',
      '✅ Milestone deduplication',
      'Strengthened tone alignment',
    ],
  },
  {
    version: '4.41.2',
    date: '2026-02-05',
    changes: [
      '✅ Fixed Vercel cache for mobile',
      'Cache-busting headers',
    ],
  },
  {
    version: '4.41.1',
    date: '2026-02-05',
    changes: [
      '✅ Milestone rounding fix',
      'Added validation scripts',
      '49 tests passing',
    ],
  },
  {
    version: '4.41.0',
    date: '2026-02-05',
    changes: [
      '✅ Major AI forecast improvements',
      '✅ 7 milestone categories',
      'Smart deduplication',
      'GlobalRankingContext',
      'Punchy Hebrew titles',
    ],
  },
  {
    version: '4.40.46',
    date: '2026-01-19',
    changes: [
      '✅ Hall of Fame matches Season Podium',
      'Single calculation for current year',
    ],
  },
  {
    version: '4.40.45',
    date: '2026-01-19',
    changes: [
      '✅ Season Podium: all player types',
      'Both rank by profit only',
    ],
  },
  {
    version: '4.40.44',
    date: '2026-01-19',
    changes: [
      '✅ Reverted v4.40.43',
      'HoF = all players, Podium = permanent',
      'Real fix: data loading + name updates',
    ],
  },
  {
    version: '4.40.42',
    date: '2026-01-19',
    changes: [
      '✅ Initial data load + storage listener',
      'Fixed empty players on first render',
      'Fixed missing sync listener',
    ],
  },
  {
    version: '4.40.41',
    date: '2026-01-19',
    changes: [
      '✅ HoF uses player STATE',
      'Fixed stale storage fetch',
    ],
  },
  {
    version: '4.40.40',
    date: '2026-01-19',
    changes: [
      '✅ HoF recalculates on data change',
      'useMemo depends on players state',
    ],
  },
  {
    version: '4.40.39',
    date: '2026-01-19',
    changes: [
      '🔍 Debug logging added',
      'Identified stale useMemo cache',
    ],
  },
  {
    version: '4.40.38',
    date: '2026-01-19',
    changes: [
      '🔍 Debug player database state',
    ],
  },
  {
    version: '4.40.37',
    date: '2026-01-19',
    changes: [
      '🐛 Debug HoF name issue',
    ],
  },
  {
    version: '4.40.36',
    date: '2026-01-19',
    changes: [
      '🔧 Fixed Season Podium names',
      '📊 Fixed Biggest Wins names',
      'Always use current names',
    ],
  },
  {
    version: '4.40.35',
    date: '2026-01-19',
    changes: [
      '🏆 HoF: current names not historical',
      'All years affected',
    ],
  },
  {
    version: '4.40.34',
    date: '2026-01-19',
    changes: [
      '✨ Unified Leaders section format',
      '🔧 Best Avg/Game sign handling',
    ],
  },
  {
    version: '4.40.33',
    date: '2026-01-19',
    changes: [
      '📊 Records align with filters',
      'No min-games on win rate',
      'No min-games on average profit',
      'Buyin King: "רכישות"',
    ],
  },
  {
    version: '4.40.32',
    date: '2026-01-05',
    changes: [
      '🔊 Voice on Undo rebuy',
      'Hebrew announcement',
      'Same voice as rebuys',
    ],
  },
  {
    version: '4.40.31',
    date: '2026-01-05',
    changes: [
      '👋 Remove player after game starts',
      'Click ✕ before they rebuy',
      'Admin only with confirmation',
    ],
  },
  {
    version: '4.40.30',
    date: '2026-01-04',
    changes: [
      '🧹 Milestone deduplication',
      'Max 2 per player',
      'Each theme once',
      'Reduced 10 → 8 milestones',
    ],
  },
  {
    version: '4.40.29',
    date: '2026-01-04',
    changes: [
      '🗑️ Removed chatbot feature',
    ],
  },
  {
    version: '4.40.26',
    date: '2026-01-04',
    changes: [
      '🌟 Dramatic milestones',
      '"מהפסיד למנצח" / "מנצח לנפגע"',
      '"מלחמת הרצפים"',
      '"הרים רוסיים" / "המקום האחרון עולה"',
      '2025 champion fades after week 2',
    ],
  },
  {
    version: '4.40.25',
    date: '2026-01-04',
    changes: [
      '🤖 Enhanced poker chatbot',
      '⚔️ Head-to-head + nemesis + victim',
      '📈 Trends + location + volatility',
      '🔮 Predictions + follow-ups',
      '30+ new patterns',
    ],
  },
  {
    version: '4.40.24',
    date: '2026-01-04',
    changes: [
      '🔥 Streaks span across years',
      'Forecasts use true streak',
      'Cross-year reporting',
    ],
  },
  {
    version: '4.40.23',
    date: '2026-01-04',
    changes: [
      '📅 Date-based chatbot questions',
      'Hebrew & English month names',
      'Auto-filters games by range',
    ],
  },
  {
    version: '4.40.22',
    date: '2026-01-04',
    changes: [
      '💬 Smarter chatbot fallback',
      '10+ new question patterns',
      '"עזרה" / "סיכום" support',
    ],
  },
  {
    version: '4.40.21',
    date: '2026-01-04',
    changes: [
      '🔍 Forecast fact-checking',
      'Auto-corrects wrong streaks',
      'Auto-corrects game counts',
      'Logs corrections',
    ],
  },
  {
    version: '4.40.20',
    date: '2026-01-04',
    changes: [
      '💬 Bulletproof chatbot',
      '20+ local question types',
      'Graceful AI fallback',
      'Better timeout handling',
    ],
  },
  {
    version: '4.40.19',
    date: '2026-01-04',
    changes: [
      '🎯 Dynamic milestones',
      'Last Game Hero / Comeback / Form',
      'Monthly position changes',
      'Removed static "Consistency King"',
    ],
  },
  {
    version: '4.40.18',
    date: '2026-01-04',
    changes: [
      '🎯 Better insights for low data',
      '3 unique sentences per player',
      'Dramatic narratives',
      'Hebrew variety + humor',
    ],
  },
  {
    version: '4.40.17',
    date: '2026-01-04',
    changes: [
      '🤖 Chatbot rewrite: full NLU',
      'AI sees all your data',
      'Hebrew or English input',
      'New purple chat UI',
    ],
  },
  {
    version: '4.40.16',
    date: '2026-01-04',
    changes: [
      '💬 Chat as floating button',
      'Cleaner navigation: 5 icons',
      '🔧 Chatbot now actually works',
      'Hebrew Q&A support',
    ],
  },
  {
    version: '4.40.15',
    date: '2026-01-04',
    changes: [
      '🔧 Nav bar: 6 icons fit',
      'Smaller icons + text',
    ],
  },
  {
    version: '4.40.14',
    date: '2026-01-21',
    changes: [
      '🐛 Fix profile sentences for low data',
      'Simple statements for 1-2 games',
      'Complex analysis: 5+ games only',
    ],
  },
  {
    version: '4.40.13',
    date: '2026-01-21',
    changes: [
      '💬 New: AI Chatbot',
      'Natural-language questions',
      'Local-first, AI-enhanced',
      'Smart fallback',
    ],
  },
  {
    version: '4.40.12',
    date: '2026-01-04',
    changes: [
      '🎯 Recent insights focus',
      'Removed repetitive consistency',
      'Reduced routine "leader" text',
      'Recent form milestone',
      'Pattern-breaking milestone',
      'Active streaks only',
    ],
  },
  {
    version: '4.40.11',
    date: '2026-01-04',
    changes: [
      '🎯 Use actual overall rankings',
      'Adjacent-only "can pass"',
      'Podium + close battles fixed',
    ],
  },
  {
    version: '4.40.10',
    date: '2026-01-04',
    changes: [
      '🤖 Fix streaks for current year',
      'No false 2-game streaks',
      'All-time still shown separately',
    ],
  },
  {
    version: '4.40.9',
    date: '2026-01-04',
    changes: [
      '👤 Profiles work with 1-2 games',
      'Style classification with single game',
      'Sentences focus on available data',
    ],
  },
  {
    version: '4.40.8',
    date: '2026-01-04',
    changes: [
      '🔧 Break-even (0) breaks streaks',
      'Consistent across all views',
    ],
  },
  {
    version: '4.40.7',
    date: '2026-01-04',
    changes: [
      '🎯 Milestones for 1-2 games',
      'Lower thresholds',
      'Simple 1-game milestones',
    ],
  },
  {
    version: '4.40.6',
    date: '2026-01-04',
    changes: [
      '🎯 Variety in consistency text',
      '5 description variations',
      'Stable but unique per player',
    ],
  },
  {
    version: '4.40.5',
    date: '2026-01-04',
    changes: [
      '🤖 No redundant profit numbers',
      'Focus on stats + storylines',
    ],
  },
  {
    version: '4.40.4',
    date: '2026-01-04',
    changes: [
      '📊 Graphs filters match Stats',
      'Same time period UI',
      'Same player filter behavior',
    ],
  },
  {
    version: '4.40.3',
    date: '2026-01-04',
    changes: [
      '🔧 Fixed Vercel build error',
      'Removed extra closing tag',
    ],
  },
  {
    version: '4.40.2',
    date: '2026-01-04',
    changes: [
      '📊 Removed redundant type filter',
      'Cleaner filter interface',
    ],
  },
  {
    version: '4.40.1',
    date: '2026-01-04',
    changes: [
      '📊 Filters always visible',
      'Helpful Hebrew empty state',
    ],
  },
  {
    version: '4.40.0',
    date: '2025-12-28',
    changes: [
      '🔄 New MemberSync role (PIN 0852)',
      'Auto cloud sync on game end',
    ],
  },
  {
    version: '4.39.12',
    date: '2025-12-28',
    changes: [
      '🍕 Compact shared expenses box',
    ],
  },
  {
    version: '4.39.11',
    date: '2025-12-28',
    changes: [
      '🍕 Full expense details in settlement',
    ],
  },
  {
    version: '4.39.10',
    date: '2025-12-28',
    changes: [
      '🍕 Pizza icons legend',
    ],
  },
  {
    version: '4.39.9',
    date: '2025-12-28',
    changes: [
      '🍕 Show payer + eater names',
    ],
  },
  {
    version: '4.39.8',
    date: '2025-12-28',
    changes: [
      '🍕 Compact expense modal',
    ],
  },
  {
    version: '4.39.7',
    date: '2025-12-28',
    changes: [
      '📊 Past tense for completed periods',
      'Skip speculative milestones',
    ],
  },
  {
    version: '4.39.6',
    date: '2025-12-28',
    changes: [
      '🍕 Pizza icons by name',
    ],
  },
  {
    version: '4.39.5',
    date: '2025-12-28',
    changes: [
      '🔀 Combined poker + expense settlements',
      'Fewer transfers between players',
    ],
  },
  {
    version: '4.39.4',
    date: '2025-12-28',
    changes: [
      '✏️ Edit existing expenses',
    ],
  },
  {
    version: '4.39.3',
    date: '2025-12-28',
    changes: [
      '🔙 Comeback after absence indicator',
      '30/60/90+ days',
    ],
  },
  {
    version: '4.39.2',
    date: '2025-12-28',
    changes: [
      '🍕 Default expense: "פיצה"',
    ],
  },
  {
    version: '4.39.1',
    date: '2025-12-28',
    changes: [
      '🔧 Forecast: explicit last-game result',
      'Strong anti-invention warnings',
    ],
  },
  {
    version: '4.39.0',
    date: '2025-12-28',
    changes: [
      '🍕 New: Shared Expenses',
      'Track food/pizza purchases',
      'Split equally among participants',
      'Separate from poker P&L',
    ],
  },
  {
    version: '4.38.22',
    date: '2025-12-28',
    changes: [
      '📅 Focus on year/half, not all-time',
      'Streak of 1 → "won/lost last"',
      'All-time only for milestones',
    ],
  },
  {
    version: '4.38.21',
    date: '2025-12-28',
    changes: [
      '🎲 Pre-select surprise candidates',
      'TL;DR with 5 key rules',
    ],
  },
  {
    version: '4.38.20',
    date: '2025-12-28',
    changes: [
      '🧹 Removed redundant prompt sections',
      '~20% shorter prompt',
    ],
  },
  {
    version: '4.38.19',
    date: '2025-12-28',
    changes: [
      '🎲 Mandatory surprise requirement',
      'Max 35% surprise rate',
    ],
  },
  {
    version: '4.38.18',
    date: '2025-12-28',
    changes: [
      '🤖 Suggested expected profit',
      '70% recent + 30% overall',
      'Recent form section',
      'Temperature 0.6',
    ],
  },
  {
    version: '4.38.17',
    date: '2025-12-28',
    changes: [
      '🎯 Reduced random variance',
      '70/30 recent/overall',
      'Stronger streak modifiers',
      'Surprise rate 25 → 35%',
    ],
  },
  {
    version: '4.38.16',
    date: '2025-12-28',
    changes: [
      '🎙️ Quick rebuy: only quick message',
    ],
  },
  {
    version: '4.38.15',
    date: '2025-12-28',
    changes: [
      '📍 Location next to date in History',
    ],
  },
  {
    version: '4.38.14',
    date: '2025-12-28',
    changes: [
      '🎙️ Hebrew feminine number forms',
      '🔊 AudioContext resume fix',
    ],
  },
  {
    version: '4.38.13',
    date: '2025-12-28',
    changes: [
      '📍 Location mandatory',
      '📍 Shown in History cards',
    ],
  },
  {
    version: '4.38.12',
    date: '2025-12-28',
    changes: [
      '🎙️ More rebuy sentences',
    ],
  },
  {
    version: '4.38.11',
    date: '2025-12-28',
    changes: [
      '🎙️ Updated quick rebuy lines',
    ],
  },
  {
    version: '4.38.10',
    date: '2025-12-28',
    changes: [
      'HoF: includes all active player types',
      'Activity = 20% of period games',
    ],
  },
  {
    version: '4.38.9',
    date: '2025-12-28',
    changes: [
      'HoF: only permanent players',
    ],
  },
  {
    version: '4.38.8',
    date: '2025-12-28',
    changes: [
      '🐛 HoF + Podium: current names',
    ],
  },
  {
    version: '4.38.7',
    date: '2025-12-28',
    changes: [
      '🎙️ Gender-neutral rebuy lines',
      'Better Hebrew pronunciation',
      'Female voice settings',
    ],
  },
  {
    version: '4.38.6',
    date: '2025-12-28',
    changes: [
      'Removed + signs on Podium / HoF',
    ],
  },
  {
    version: '4.38.5',
    date: '2025-12-28',
    changes: [
      '🏅 HoF: all players, top performers',
      'Min 20% / 3 games',
    ],
  },
  {
    version: '4.38.4',
    date: '2025-12-28',
    changes: [
      '🥇🥈🥉 HoF: top 3 per period',
      'Player + profit per place',
    ],
  },
  {
    version: '4.38.3',
    date: '2025-12-28',
    changes: [
      '📤 HoF: screenshot share',
    ],
  },
  {
    version: '4.38.2',
    date: '2025-12-28',
    changes: [
      'HoF includes current year',
      'Auto-adds new years',
    ],
  },
  {
    version: '4.38.1',
    date: '2025-12-28',
    changes: [
      '🏅 New: Hall of Fame',
      'H1, H2, Yearly winners',
      'Years 2021 to present',
    ],
  },
  {
    version: '4.38.0',
    date: '2025-12-28',
    changes: [
      '🏆 New: Season Podium (top 3)',
      'Independent of filters',
      'Share as screenshot',
    ],
  },
  {
    version: '4.37.11',
    date: '2025-12-25',
    changes: [
      'UI: last 6 games are actually latest',
    ],
  },
  {
    version: '4.37.10',
    date: '2025-12-25',
    changes: [
      '🐛 Player games modal: ALL games',
      '🐛 Hide rebuy data for All Time',
    ],
  },
  {
    version: '4.37.9',
    date: '2025-12-25',
    changes: [
      '🐛 Insights shows ALL players',
    ],
  },
  {
    version: '4.37.8',
    date: '2025-12-25',
    changes: [
      '🐛 Double-minus fix in milestones',
      '🐛 "participations" not "games"',
    ],
  },
  {
    version: '4.37.7',
    date: '2025-12-25',
    changes: [
      'UI: menu cards fit container',
    ],
  },
  {
    version: '4.37.6',
    date: '2025-12-25',
    changes: [
      '🐛 Dedup duplicate milestones',
    ],
  },
  {
    version: '4.37.5',
    date: '2025-12-25',
    changes: [
      'UI: limit player stats to 6 games',
    ],
  },
  {
    version: '4.37.4',
    date: '2025-12-25',
    changes: [
      'UI: aligned menu card sizes',
    ],
  },
  {
    version: '4.37.3',
    date: '2025-12-25',
    changes: [
      '🐛 Null safety for empty player list',
    ],
  },
  {
    version: '4.37.2',
    date: '2025-12-25',
    changes: [
      '🐛 biggestLoss sign fix',
      '🐛 Comeback King logic fix',
      '🐛 Volatility / sentence formatting',
      '🐛 Array mutation fix',
    ],
  },
  {
    version: '4.37.1',
    date: '2025-12-25',
    changes: [
      '🐛 Build error: duplicate variable',
    ],
  },
  {
    version: '4.37.0',
    date: '2025-12-25',
    changes: [
      '🏷️ Player styles rewritten',
      'New labels: רווחי, מפסיד, חם, קר…',
      'Streak-based styles take priority',
      'Clearer per-style meaning',
    ],
  },
  {
    version: '4.36.0',
    date: '2025-12-25',
    changes: [
      '🎯 8 new milestone types (20 total)',
      'Win rate, biggest loser, volatility, …',
      'Top 8 by priority shown',
    ],
  },
  {
    version: '4.35.0',
    date: '2025-12-25',
    changes: [
      '🏆 Year/half-year championship titles',
      '"אלוף 2025?" / "אלוף H2?"',
      'Dramatic questions',
      '"מרדף על מקום 2"',
    ],
  },
  {
    version: '4.34.0',
    date: '2025-12-25',
    changes: [
      '🔧 Rebuy data: 2026+ only',
      '🎯 Realistic milestone gaps',
      'Max 80₪ "can pass" gap',
    ],
  },
  {
    version: '4.33.0',
    date: '2025-12-25',
    changes: [
      '🎨 Player styles: multi-factor classification',
      '📝 60+ unique sentences in 12 categories',
      'Variety per view',
    ],
  },
  {
    version: '4.32.0',
    date: '2025-12-25',
    changes: [
      '🎯 Creative milestone variety',
      '👤 Profiles: flowing narrative',
      '2-3 sentences per player',
    ],
  },
  {
    version: '4.31.4',
    date: '2025-12-25',
    changes: [
      '🐛 No duplicate milestones',
      'One best candidate per category',
    ],
  },
  {
    version: '4.31.3',
    date: '2025-12-25',
    changes: [
      '🐛 Lose streak duplicates removed',
      'Section 12 only for -2 streaks',
    ],
  },
  {
    version: '4.31.2',
    date: '2025-12-25',
    changes: [
      '🧪 25 tests across 8 categories',
      'Duplicate prevention + integrity',
    ],
  },
  {
    version: '4.31.1',
    date: '2025-12-25',
    changes: [
      '🐛 Record-chase duplicates fixed',
      'No 0-win players in record chase',
    ],
  },
  {
    version: '4.31.0',
    date: '2025-12-25',
    changes: [
      '🎯 New: Insights tab in Statistics',
      'Player profiles + suggestions',
      'All filters apply',
    ],
  },
  {
    version: '4.30.0',
    date: '2025-12-25',
    changes: [
      '🎆 "Fresh Start" milestones',
      'Year/half kickoff',
      'Graceful empty handling',
    ],
  },
  {
    version: '4.29.0',
    date: '2025-12-25',
    changes: [
      '🗓️ Year transition handling',
      '🏆 "2025 Final Results" in January',
      '🥈🥉 2nd / 3rd shown',
      '📊 H1 finals in July',
    ],
  },
  {
    version: '4.28.0',
    date: '2025-12-25',
    changes: [
      '📊 H2 tracking milestones',
      '🏆 December year-end specials',
      '⏰ "Last chance for 2025"',
      '🎢 Volatility alerts',
      '👑 Half-year leader highlights',
    ],
  },
  {
    version: '4.27.0',
    date: '2025-12-25',
    changes: [
      '🧪 20+ tests across 6 categories',
      '🐛 Forecast date format DD/MM/YYYY',
      'Per-player verification helper',
    ],
  },
  {
    version: '4.26.0',
    date: '2025-12-25',
    changes: [
      '🐛 Full game history (was 6 games)',
      'Wrong year-profit fixed',
      'Date parser: dot/slash/ISO',
    ],
  },
  {
    version: '4.25.0',
    date: '2025-12-25',
    changes: [
      '🐛 Date format mismatch fix',
      'Year-table milestones: 5+ games',
    ],
  },
  {
    version: '4.24.1',
    date: '2025-12-25',
    changes: [
      '🔍 Year-profit logging',
      'Year-table: 5+ games required',
    ],
  },
  {
    version: '4.24.0',
    date: '2025-12-25',
    changes: [
      '🎨 Mandatory sentence variety',
      'Banned "במקום ה-X" opener',
      '7 distinct opening patterns',
    ],
  },
  {
    version: '4.23.1',
    date: '2025-12-25',
    changes: [
      '🎯 No invented positive facts',
      '7-10 interesting milestones',
      'Priority 50+ only',
    ],
  },
  {
    version: '4.23.0',
    date: '2025-12-25',
    changes: [
      '🚨 Critical accuracy rewrite',
      'Year stats per player',
      'Explicit RANK field',
      'Verification checklist',
    ],
  },
  {
    version: '4.22.0',
    date: '2025-12-25',
    changes: [
      '📸 Milestones split: 5 per page',
      '🎯 No false record claims',
      'Personal best records added',
      '10 milestones guaranteed',
    ],
  },
  {
    version: '4.21.1',
    date: '2025-12-25',
    changes: [
      '🚨 Every number needs context',
      'Specify which table',
      'No vague references',
    ],
  },
  {
    version: '4.21.0',
    date: '2025-12-25',
    changes: [
      '📝 Longer milestone descriptions',
      'Specify which table',
      'Explain why it matters',
    ],
  },
  {
    version: '4.20.4',
    date: '2025-12-25',
    changes: [
      '🔤 RTL Hebrew alignment',
      '🔢 Whole numbers only',
      '🎯 Always 10 milestones',
    ],
  },
  {
    version: '4.20.3',
    date: '2025-12-25',
    changes: [
      '📝 No need to repeat profit number',
      'Focus on the story',
    ],
  },
  {
    version: '4.20.2',
    date: '2025-12-25',
    changes: [
      '🔢 Number must equal expectedProfit',
      'Optional sentence without number',
    ],
  },
  {
    version: '4.20.1',
    date: '2025-12-25',
    changes: [
      '🔗 Sentence must match expectedProfit',
      'Tone correlates with prediction',
    ],
  },
  {
    version: '4.20.0',
    date: '2025-12-25',
    changes: [
      '🎯 New: Milestones button',
      'Top 7-10 highlights',
      'WhatsApp screenshot share',
    ],
  },
  {
    version: '4.19.1',
    date: '2025-12-25',
    changes: [
      '🎯 10 more milestone types',
      'Win rate, close battles, jumps',
      'Recovery, monthly counts',
    ],
  },
  {
    version: '4.19.0',
    date: '2025-12-25',
    changes: [
      '🎯 Multi-timeframe milestones',
      'Year + Half + Monthly',
      'All clearly labeled',
    ],
  },
  {
    version: '4.18.2',
    date: '2025-12-25',
    changes: [
      '📊 Explicit "ALL-TIME" labels',
      'Current rank + amounts',
    ],
  },
  {
    version: '4.18.1',
    date: '2025-12-25',
    changes: [
      '🎰 20 random rebuy sounds',
    ],
  },
  {
    version: '4.18.0',
    date: '2025-12-25',
    changes: [
      '🎯 New: Records at Stake',
      'Leaderboard passing hints',
      'Streak / round-number alerts',
    ],
  },
  {
    version: '4.17.2',
    date: '2025-12-25',
    changes: [
      '📊 Show AI actual game stats',
      '📋 Recent example games',
      '✅ Hard profit constraints',
    ],
  },
  {
    version: '4.17.1',
    date: '2025-12-25',
    changes: [
      '🎯 Realistic profit ranges',
      '💚 Special handling for Tomer',
      '🚫 Stronger anti-repetition',
    ],
  },
  {
    version: '4.17.0',
    date: '2025-12-25',
    changes: [
      '🤖 Forecast v3.0: Legacy Factor',
      'All-time records included',
      'Nemesis angle',
      'Hebrew output, English reasoning',
    ],
  },
  {
    version: '4.16.24',
    date: '2025-12-22',
    changes: [
      'Fix: Statistics blank screen',
    ],
  },
  {
    version: '4.16.23',
    date: '2025-12-22',
    changes: [
      'Top 20 Wins: filtered by period',
    ],
  },
  {
    version: '4.16.22',
    date: '2025-12-22',
    changes: [
      'Graphs: removed emoji from title',
    ],
  },
  {
    version: '4.16.21',
    date: '2025-12-22',
    changes: [
      'Stats: compact sort + Gain/Loss',
    ],
  },
  {
    version: '4.16.20',
    date: '2025-12-22',
    changes: [
      'Stats: sort dropdown',
    ],
  },
  {
    version: '4.16.19',
    date: '2025-12-22',
    changes: [
      'Stats: cycling sort button',
    ],
  },
  {
    version: '4.16.18',
    date: '2025-12-21',
    changes: [
      'Voice: reverted quick rebuy',
    ],
  },
  {
    version: '4.16.17',
    date: '2025-12-21',
    changes: [
      'Voice: simplified quick rebuy',
    ],
  },
  {
    version: '4.16.16',
    date: '2025-12-21',
    changes: [
      'Voice: updated rebuy sentences',
    ],
  },
  {
    version: '4.16.15',
    date: '2025-12-21',
    changes: [
      'Graphs accessible to admin + member',
    ],
  },
  {
    version: '4.16.14',
    date: '2025-12-21',
    changes: [
      'H2H: big-win/loss threshold ₪150',
    ],
  },
  {
    version: '4.16.13',
    date: '2025-12-21',
    changes: [
      'Voice: 1st + 3rd rebuy fixes',
    ],
  },
  {
    version: '4.16.12',
    date: '2025-12-21',
    changes: [
      'Voice: natural Hebrew sentences',
    ],
  },
  {
    version: '4.16.11',
    date: '2025-12-21',
    changes: [
      'H2H: play-style legend',
    ],
  },
  {
    version: '4.16.10',
    date: '2025-12-21',
    changes: [
      'Voice: quick rebuy = 5 min',
    ],
  },
  {
    version: '4.16.9',
    date: '2025-12-21',
    changes: [
      'Voice: based on rebuy count',
      'First rebuy = first message',
      'Shorter Hebrew sentences',
    ],
  },
  {
    version: '4.16.8',
    date: '2025-12-21',
    changes: [
      'Fix: Graphs blank screen',
    ],
  },
  {
    version: '4.16.7',
    date: '2025-12-21',
    changes: [
      'Sound: ching-ching coin',
      'Display: 1.5 / 2.5 rebuys',
      'Voice: "קנה אחד" for 1',
    ],
  },
  {
    version: '4.16.6',
    date: '2025-12-21',
    changes: [
      'Fix: H2H blank screen',
      '🔥 Streaks & recent form',
    ],
  },
  {
    version: '4.16.5',
    date: '2025-12-21',
    changes: [
      'Voice: "קָנָה" with niqqud',
      '0.5 counter fix',
    ],
  },
  {
    version: '4.16.4',
    date: '2025-12-21',
    changes: [
      'H2H: direct battles + recent form',
      'Play style + volatility',
    ],
  },
  {
    version: '4.16.3',
    date: '2025-12-21',
    changes: [
      'Voice: cash-drawer sound',
      '"קנה" → "נכנס"',
      'Hebrew totals, lower pitch',
    ],
  },
  {
    version: '4.16.2',
    date: '2025-12-21',
    changes: [
      'Voice: "קנה חצי" works',
      '3 cash-register variations',
      'Hebrew totals',
    ],
  },
  {
    version: '4.16.1',
    date: '2025-12-21',
    changes: [
      'New: Monthly Profit bar chart',
      'Best/Worst/Average month stats',
    ],
  },
  {
    version: '4.16.0',
    date: '2025-12-21',
    changes: [
      'New: Month filter in Stats + Graphs',
    ],
  },
  {
    version: '4.15.1',
    date: '2025-12-21',
    changes: [
      'Sync: only completed games upload',
      'Removed 7 stale incomplete games',
    ],
  },
  {
    version: '4.15.0',
    date: '2025-12-21',
    changes: [
      '🤖 Forecast v2.0: prompt rewrite',
      'Player archetypes',
      'Emotional hooks',
      'Lower temperature 0.75',
    ],
  },
  {
    version: '4.14.4',
    date: '2025-12-21',
    changes: [
      'H2H: shared games / total',
    ],
  },
  {
    version: '4.14.3',
    date: '2025-12-21',
    changes: [
      'Graphs: removed tooltip',
    ],
  },
  {
    version: '4.14.2',
    date: '2025-12-21',
    changes: [
      'Graphs: tooltip in panel below',
    ],
  },
  {
    version: '4.14.1',
    date: '2025-12-21',
    changes: [
      'Graphs: removed Race chart',
      'Period filter + colored legend',
    ],
  },
  {
    version: '4.14.0',
    date: '2025-12-21',
    changes: [
      '🔄 New: resume interrupted games',
      'Auto-save during chip entry',
      'Optional abandon flow',
    ],
  },
  {
    version: '4.13.3',
    date: '2025-12-21',
    changes: [
      '💸 No more tiny transfers',
      'All transfers ≥ minTransfer',
    ],
  },
  {
    version: '4.13.0',
    date: '2025-12-21',
    changes: [
      '🔮 Forecast flow redesigned',
      'Forecast in New Game only',
      'Mismatch dialog on roster change',
      'Comparison at game end',
    ],
  },
  {
    version: '4.11.9',
    date: '2025-12-18',
    changes: [
      'New: Top 20 Single Night Wins',
      'Clickable rows + share button',
    ],
  },
  {
    version: '4.11.8',
    date: '2025-12-18',
    changes: [
      'Live game forecast: split sharing',
    ],
  },
  {
    version: '4.11.6',
    date: '2025-12-18',
    changes: [
      'Forecast vs Reality: compact table',
      'AI summary always visible',
    ],
  },
  {
    version: '4.11.5',
    date: '2025-12-18',
    changes: [
      'Player stats: 6 games (was 15)',
    ],
  },
  {
    version: '4.11.4',
    date: '2025-12-18',
    changes: [
      'Chip count: name in numpad header',
      'No auto-open',
    ],
  },
  {
    version: '4.11.3',
    date: '2025-12-18',
    changes: [
      'Forecast: polished prompt',
      'Sentence 25-35 words',
      'Unique story per player',
    ],
  },
  {
    version: '4.11.2',
    date: '2025-12-18',
    changes: [
      'Forecast comparison: rating system',
      'Accurate=2 / Close=1 / Missed=0',
      'Levels: מעולה / טוב / סביר / חלש',
    ],
  },
  {
    version: '4.11.1',
    date: '2025-12-18',
    changes: [
      'Chip count: user-controlled flow',
      'Auto-advance through chip colors',
    ],
  },
  {
    version: '4.11.0',
    date: '2025-12-18',
    changes: [
      'Forecast comparison: gap-based',
      '✓ ≤30 / ~ 31-60 / ✗ >60',
      'Legend + admin-only forecast button',
    ],
  },
  {
    version: '4.10.8',
    date: '2025-12-18',
    changes: [
      'Forecast: balanced prompt',
      'Historical-average expected profit',
      'Highlights with specific numbers',
    ],
  },
  {
    version: '4.10.7',
    date: '2025-12-18',
    changes: [
      'Forecast button: admin only',
    ],
  },
  {
    version: '4.10.6',
    date: '2025-12-18',
    changes: [
      'New: forecast from Live Game',
      'Save + share via WhatsApp',
    ],
  },
  {
    version: '4.10.5',
    date: '2025-12-18',
    changes: [
      'Share forecast on game start',
      'Forecast in result screenshots',
      'AI accuracy comment',
    ],
  },
  {
    version: '4.10.4',
    date: '2025-12-18',
    changes: [
      'New: Forecast vs Reality at end',
      'AI accuracy comment',
      'Direction accuracy ✓/✗',
    ],
  },
  {
    version: '4.10.3',
    date: '2025-12-18',
    changes: [
      'Forecast: smarter prompt',
      'Unique highlight per player',
      'Shorter, punchier sentences',
    ],
  },
  {
    version: '4.10.2',
    date: '2025-12-18',
    changes: [
      'Forecast screenshot: sort fix',
      'Minus signs shown',
    ],
  },
  {
    version: '4.10.1',
    date: '2025-12-18',
    changes: [
      'Forecast: rate-limit countdown',
      'Static fallback option',
    ],
  },
  {
    version: '4.10.0',
    date: '2025-12-18',
    changes: [
      'Forecast: player dynamics analysis',
      '15 games of history',
      'Rivalry detection',
    ],
  },
  {
    version: '4.9.9',
    date: '2025-12-18',
    changes: [
      'Forecast: more variety per run',
      'Random seed + timestamp',
    ],
  },
  {
    version: '4.9.8',
    date: '2025-12-18',
    changes: [
      'Data fix: corrected player types',
      'Synced via cloud',
    ],
  },
  {
    version: '4.9.7',
    date: '2025-12-18',
    changes: [
      'Forecast: sorted by expected profit',
    ],
  },
  {
    version: '4.9.6',
    date: '2025-12-18',
    changes: [
      'Forecast: split into screenshots',
      '5 players per page',
    ],
  },
  {
    version: '4.9.4',
    date: '2025-12-18',
    changes: [
      'UI: aligned medal positions',
    ],
  },
  {
    version: '4.9.2',
    date: '2025-12-18',
    changes: [
      'Voice: prefer female English voices',
    ],
  },
  {
    version: '4.9.1',
    date: '2025-12-18',
    changes: [
      'Voice: better English voice selection',
    ],
  },
  {
    version: '4.9.0',
    date: '2024-12-18',
    changes: [
      'Forecast: API diagnostic rewrite',
      'Lists available models first',
    ],
  },
  {
    version: '4.8.11',
    date: '2025-12-18',
    changes: [
      'Voice: Hebrew name + English action',
    ],
  },
  {
    version: '4.8.10',
    date: '2025-12-18',
    changes: [
      'Voice: alert chime before name',
    ],
  },
  {
    version: '4.8.9',
    date: '2024-12-18',
    changes: [
      'Forecast: auto-detect Gemini model',
      'Saves working model',
    ],
  },
  {
    version: '4.8.8',
    date: '2025-12-18',
    changes: [
      'Voice: Hebrew "קנה" / "קנה חצי"',
    ],
  },
  {
    version: '4.8.7',
    date: '2025-12-18',
    changes: [
      'New: voice announcement for buyins',
    ],
  },
  {
    version: '4.8.6',
    date: '2024-12-18',
    changes: [
      'Fix: AI model endpoint',
    ],
  },
  {
    version: '4.8.5',
    date: '2024-12-18',
    changes: [
      'Forecast: dynamic profit range',
      'Based on player history',
    ],
  },
  {
    version: '4.8.4',
    date: '2024-12-18',
    changes: [
      'Forecast: better prompt rules',
      'Highlight explains the reason',
      'Recent games weighted more',
    ],
  },
  {
    version: '4.8.3',
    date: '2025-12-18',
    changes: [
      'Screenshot: vertical layout',
      'Share sends 2 images',
    ],
  },
  {
    version: '4.8.2',
    date: '2024-12-18',
    changes: [
      'Forecast: API key test fixed',
      'Full game history per player',
    ],
  },
  {
    version: '4.8.1',
    date: '2025-12-18',
    changes: [
      'Screenshot: 2-column layout',
    ],
  },
  {
    version: '4.8.0',
    date: '2024-12-18',
    changes: [
      'New: AI-Powered Forecasts',
      'Uses Google Gemini',
      'Sarcastic comments for absentees',
      'Free with API key',
    ],
  },
  {
    version: '4.7.0',
    date: '2025-12-18',
    changes: [
      'New: Graphs feature (Admin only)',
      'Cumulative profit chart',
      'Head-to-head comparison',
      'Leaderboard race',
    ],
  },
  {
    version: '4.6.41',
    date: '2025-12-18',
    changes: [
      'Removed historical-import (now via cloud)',
    ],
  },
  {
    version: '4.6.40',
    date: '2025-12-18',
    changes: [
      'Fix: GitHub fetch CORS',
    ],
  },
  {
    version: '4.6.39',
    date: '2025-12-18',
    changes: [
      'Fix: UTF-8 decoding for Hebrew names',
    ],
  },
  {
    version: '4.6.38',
    date: '2025-12-18',
    changes: [
      'Fix: sync via API not raw CDN',
    ],
  },
  {
    version: '4.6.37',
    date: '2025-12-18',
    changes: [
      'Sync: page reloads after sync',
    ],
  },
  {
    version: '4.6.36',
    date: '2025-12-18',
    changes: [
      'Critical: stats works after sync',
      'Player IDs matched correctly',
    ],
  },
  {
    version: '4.6.35',
    date: '2025-12-18',
    changes: [
      'Player stats: grey arrow',
    ],
  },
  {
    version: '4.6.34',
    date: '2025-12-18',
    changes: [
      'Fix: synced players have correct type',
    ],
  },
  {
    version: '4.6.33',
    date: '2025-12-18',
    changes: [
      'Player stats: aligned with Records design',
      '2-column grid + icons + labels',
    ],
  },
  {
    version: '4.6.32',
    date: '2025-12-18',
    changes: [
      'Cloud sync: full replacement',
      'Version tracking',
      'Auto-sync on game delete',
    ],
  },
  {
    version: '4.6.30',
    date: '2025-12-18',
    changes: [
      'Stat-card boxes match Records design',
    ],
  },
  {
    version: '4.6.29',
    date: '2025-12-18',
    changes: [
      'Player stats: timeframe header',
    ],
  },
  {
    version: '4.6.28',
    date: '2025-12-18',
    changes: [
      'Streaks: "3 Wins" / "4 Losses"',
    ],
  },
  {
    version: '4.6.27',
    date: '2025-12-18',
    changes: [
      'Cloud sync: delta mode',
      'Force Full Sync button',
    ],
  },
  {
    version: '4.6.26',
    date: '2025-12-18',
    changes: [
      'Records title shows timeframe',
    ],
  },
  {
    version: '4.6.25',
    date: '2025-12-18',
    changes: [
      'Records header: English only',
      'Compact streak display',
    ],
  },
  {
    version: '4.6.24',
    date: '2025-12-18',
    changes: [
      'Records: gray arrow for clickable',
    ],
  },
  {
    version: '4.6.23',
    date: '2025-12-18',
    changes: [
      'Records: cleaner layout',
      'Shorter player-stat labels',
    ],
  },
  {
    version: '4.6.22',
    date: '2025-12-18',
    changes: [
      'Cloud sync: full data replacement',
      'Deletes propagate to all users',
    ],
  },
  {
    version: '4.6.21',
    date: '2025-12-18',
    changes: [
      'Records: layout fix',
    ],
  },
  {
    version: '4.6.20',
    date: '2025-12-18',
    changes: [
      'New: GitHub Cloud Sync',
      'Auto-sync on game complete',
      'Viewer role excluded',
    ],
  },
  {
    version: '4.6.19',
    date: '2025-12-18',
    changes: [
      'All numbers: whole numbers only',
    ],
  },
  {
    version: '4.6.18',
    date: '2025-12-18',
    changes: [
      'Numbers: thousand separators',
    ],
  },
  {
    version: '4.6.17',
    date: '2025-12-18',
    changes: [
      'Player W/L bar: latest on right',
      'Date includes year',
    ],
  },
  {
    version: '4.6.16',
    date: '2025-12-18',
    changes: [
      'Stats screenshot: no share button',
    ],
  },
  {
    version: '4.6.15',
    date: '2025-12-18',
    changes: [
      'Stats screenshot: includes share button',
    ],
  },
  {
    version: '4.6.14',
    date: '2025-12-18',
    changes: [
      'Stats: smaller centered share button',
    ],
  },
  {
    version: '4.6.13',
    date: '2025-12-18',
    changes: [
      'Player games respect period filter',
    ],
  },
  {
    version: '4.6.12',
    date: '2025-12-18',
    changes: [
      'Stats: WhatsApp screenshot share',
    ],
  },
  {
    version: '4.6.11',
    date: '2025-12-18',
    changes: [
      'Fix: Stats crash (useRef import)',
    ],
  },
  {
    version: '4.6.10',
    date: '2025-12-18',
    changes: [
      'Import: shows file prep date',
    ],
  },
  {
    version: '4.6.9',
    date: '2025-12-18',
    changes: [
      'Period preserved in navigation',
      'Filter changes don\'t reopen modal',
    ],
  },
  {
    version: '4.6.8',
    date: '2025-12-18',
    changes: [
      'Import: file prep timestamp',
    ],
  },
  {
    version: '4.6.7',
    date: '2025-12-18',
    changes: [
      'Stats table: better column spacing',
    ],
  },
  {
    version: '4.6.6',
    date: '2025-12-18',
    changes: [
      'Stats table: compact, no wrap',
    ],
  },
  {
    version: '4.6.5',
    date: '2025-12-18',
    changes: [
      'Records: English labels',
    ],
  },
  {
    version: '4.6.4',
    date: '2025-12-18',
    changes: [
      'Stats table: Avg column',
      'Whole numbers only',
      'Medals after name',
    ],
  },
  {
    version: '4.6.3',
    date: '2025-12-18',
    changes: [
      'Renamed "All-Time Leaders" → "מובילים"',
    ],
  },
  {
    version: '4.6.1',
    date: '2025-12-17',
    changes: [
      'Active filter: 33% of period games',
    ],
  },
  {
    version: '4.6.0',
    date: '2024-12-17',
    changes: [
      'Forecast: gender support for מור',
    ],
  },
  {
    version: '4.5.9',
    date: '2025-12-17',
    changes: [
      'Filter explanation: "מעל 33%"',
    ],
  },
  {
    version: '4.5.8',
    date: '2025-12-17',
    changes: [
      'Active filter label clarified',
    ],
  },
  {
    version: '4.5.7',
    date: '2025-12-17',
    changes: [
      'Filter buttons no longer trigger popups',
    ],
  },
  {
    version: '4.5.6',
    date: '2025-12-17',
    changes: [
      'Stat box respects period',
      'Game details scrolls to top',
      'Back navigation preserves view',
    ],
  },
  {
    version: '4.5.5',
    date: '2024-12-17',
    changes: [
      'Forecast: gender-aware Hebrew',
      'Auto-detect female names',
    ],
  },
  {
    version: '4.5.4',
    date: '2025-12-17',
    changes: [
      'Player view: all stat boxes clickable',
      'Stats records-style modal',
    ],
  },
  {
    version: '4.5.3',
    date: '2024-12-17',
    changes: [
      'Forecast: sarcastic for absentees',
      '3+ / 6+ / year+ levels',
    ],
  },
  {
    version: '4.5.2',
    date: '2025-12-17',
    changes: [
      'Filter buttons no popups',
      'Click row in table → game history',
    ],
  },
  {
    version: '4.5.1',
    date: '2025-12-17',
    changes: [
      'Settings tab: "Backup & Restore"',
    ],
  },
  {
    version: '4.5.0',
    date: '2025-12-17',
    changes: [
      'Player stats: last 6 games',
      'Clickable game tiles',
      'Scroll to player on return',
    ],
  },
  {
    version: '4.4.0',
    date: '2024-12-17',
    changes: [
      'Forecast: time-aware sentences',
      'No "לאחרונה" for absent players',
      'Returning-player handling',
    ],
  },
  {
    version: '4.3.6',
    date: '2025-12-17',
    changes: [
      'Back returns to record details',
    ],
  },
  {
    version: '4.3.5',
    date: '2024-12-17',
    changes: [
      'Back returns to Records view',
    ],
  },
  {
    version: '4.3.4',
    date: '2024-12-17',
    changes: [
      'Records: per-player "פרטים"',
    ],
  },
  {
    version: '4.3.3',
    date: '2024-12-17',
    changes: [
      'Records: dedicated back-flow',
    ],
  },
  {
    version: '4.3.2',
    date: '2024-12-17',
    changes: [
      'Forecast: fully dynamic per run',
      'Doubled sentence variety',
    ],
  },
  {
    version: '4.3.1',
    date: '2024-12-17',
    changes: [
      'Records: DD/MM/YYYY dates',
      'Click row → game details',
    ],
  },
  {
    version: '4.3.0',
    date: '2024-12-17',
    changes: [
      'Forecast: dynamic per-player highlights',
      'Detects streaks/comebacks/volatility',
    ],
  },
  {
    version: '4.2.3',
    date: '2024-12-17',
    changes: [
      'Records drill-down: actual data',
      '"פרטים ❯" button',
    ],
  },
  {
    version: '4.2.2',
    date: '2024-12-17',
    changes: [
      'Forecast: stats highlights',
      'Creative sentences separate',
    ],
  },
  {
    version: '4.2.1',
    date: '2024-12-17',
    changes: [
      'Records: 🔍 to see games',
    ],
  },
  {
    version: '4.2.0',
    date: '2024-12-17',
    changes: [
      'Forecast: 60% recent / 40% history',
      'Streak badges 🔥/❄️',
      'Trend detection',
      'Smarter surprises',
    ],
  },
  {
    version: '4.1.3',
    date: '2024-12-17',
    changes: [
      'Fix: forecast button works',
    ],
  },
  {
    version: '4.1.2',
    date: '2024-12-17',
    changes: [
      'Fix: אורח filter highlight',
    ],
  },
  {
    version: '4.1.1',
    date: '2024-12-17',
    changes: [
      'Forecast: rewritten sentences',
      'Smart surprise system',
      'Screenshot WhatsApp share',
    ],
  },
  {
    version: '4.1.0',
    date: '2024-12-17',
    changes: [
      'Roles: Admin / Member / Viewer',
      'PIN-based access',
      'UI adapts to permissions',
    ],
  },
  {
    version: '4.0.0',
    date: '2024-12-17',
    changes: [
      'Forecast 3.0: pro overhaul',
      'Smart surprise (≤35%)',
      'Unique sentences per player',
      'Visual legend',
      'Cached forecasts',
    ],
  },
  {
    version: '3.9.9',
    date: '2024-12-17',
    changes: [
      'Records: name + value side by side',
    ],
  },
  {
    version: '3.9.8',
    date: '2024-12-17',
    changes: [
      'Records: expandable ties',
    ],
  },
  {
    version: '3.9.7',
    date: '2024-12-17',
    changes: [
      'History: consistent buyins display',
    ],
  },
  {
    version: '3.9.6',
    date: '2024-12-17',
    changes: [
      'History: all players sorted by profit',
      '"פרטים מלאים" button',
    ],
  },
  {
    version: '3.9.5',
    date: '2024-12-17',
    changes: [
      'Active Players filter at top',
      'On by default',
    ],
  },
  {
    version: '3.9.4',
    date: '2024-12-17',
    changes: [
      'Stats default: current half-year',
    ],
  },
  {
    version: '3.9.3',
    date: '2024-12-17',
    changes: [
      'iOS-style toggle for Active Players',
      'Compact year selector',
    ],
  },
  {
    version: '3.9.2',
    date: '2024-12-17',
    changes: [
      'Bugfix: JSX syntax error',
    ],
  },
  {
    version: '3.8.0',
    date: '2024-12-17',
    changes: [
      'New game: location selector',
      'Quick + custom options',
    ],
  },
  {
    version: '3.7.2',
    date: '2024-12-17',
    changes: [
      'Removed Dec-6 auto-import',
    ],
  },
  {
    version: '3.7.1',
    date: '2024-12-17',
    changes: [
      'New game: compact layout',
      '11 players visible no-scroll',
    ],
  },
  {
    version: '3.7.0',
    date: '2024-12-17',
    changes: [
      'Terminology: "Rebuy" → "Buyin"',
    ],
  },
  {
    version: '3.6.4',
    date: '2024-12-17',
    changes: [
      'Guest badge: grey background',
    ],
  },
  {
    version: '3.6.3',
    date: '2024-12-17',
    changes: [
      'Labels: אורח / מזדמן (singular)',
      'Guest icon: 🏠',
    ],
  },
  {
    version: '3.6.2',
    date: '2024-12-17',
    changes: [
      'Settings: players sorted by type',
    ],
  },
  {
    version: '3.6.1',
    date: '2024-12-17',
    changes: [
      'Import: read player types',
    ],
  },
  {
    version: '3.6.0',
    date: '2024-12-17',
    changes: [
      'Import replaces all data',
      '217 games from Excel',
    ],
  },
  {
    version: '3.5.0',
    date: '2024-12-16',
    changes: [
      'Renamed types: קבוע / אורח / מזדמן',
      'New icons + Hebrew descriptions',
    ],
  },
  {
    version: '3.4.3',
    date: '2024-12-16',
    changes: [
      'UI: unified selection colors',
    ],
  },
  {
    version: '3.4.2',
    date: '2024-12-16',
    changes: [
      'Bugfix: Select/Deselect All',
      'Bugfix: Stats Clear button',
    ],
  },
  {
    version: '3.4.1',
    date: '2024-12-16',
    changes: [
      'Bugfix: tab-switch freeze',
      'Stats: memoization added',
    ],
  },
  {
    version: '3.4.0',
    date: '2024-12-16',
    changes: [
      'Stats: multi-select player type',
    ],
  },
  {
    version: '3.3.0',
    date: '2024-12-16',
    changes: [
      'Stats: minimum games filter',
    ],
  },
  {
    version: '3.2.0',
    date: '2024-12-16',
    changes: [
      'Stats: time period filter',
      'Filter by year (2021+)',
    ],
  },
  {
    version: '3.1.0',
    date: '2024-12-16',
    changes: [
      'Excel import: 213 historical games',
      'Backup before applying',
    ],
  },
  {
    version: '3.0.0',
    date: '2024-12-16',
    changes: [
      '3 player types: Permanent / Guest / Occasional',
      'Stats: filter by type',
      'Settings: type editor',
    ],
  },
  {
    version: '2.10.0',
    date: '2024-12-16',
    changes: [
      'Backup: Download to Downloads',
    ],
  },
  {
    version: '2.9.9',
    date: '2024-12-16',
    changes: [
      'Backup: Open WhatsApp button',
    ],
  },
  {
    version: '2.9.8',
    date: '2024-12-16',
    changes: [
      'Backup: WhatsApp share instructions',
    ],
  },
  {
    version: '2.9.7',
    date: '2024-12-16',
    changes: [
      'Backup: download fallback for share',
    ],
  },
  {
    version: '2.9.6',
    date: '2024-12-16',
    changes: [
      'Backup: share JSON file',
    ],
  },
  {
    version: '2.9.5',
    date: '2024-12-16',
    changes: [
      'Backup: WhatsApp share option',
    ],
  },
  {
    version: '2.9.4',
    date: '2024-12-16',
    changes: [
      'Stats: date below each game tile',
    ],
  },
  {
    version: '2.9.3',
    date: '2024-12-16',
    changes: [
      'Stats: "אחרון" label',
    ],
  },
  {
    version: '2.9.2',
    date: '2024-12-16',
    changes: [
      'Stats: ▲ on most recent game',
    ],
  },
  {
    version: '2.9.1',
    date: '2024-12-16',
    changes: [
      'Stats: 6 games (was 5)',
      'Most recent on the left',
    ],
  },
  {
    version: '2.9.0',
    date: '2024-12-16',
    changes: [
      'Forecast 2.0: complete overhaul',
      '40% surprise rate',
      '100+ unique Hebrew sentences',
    ],
  },
  {
    version: '2.8.4',
    date: '2024-12-15',
    changes: [
      'Forecast balanced: zero-sum',
    ],
  },
  {
    version: '2.8.3',
    date: '2024-12-15',
    changes: [
      'Auto backup: Sun → Fri',
    ],
  },
  {
    version: '2.8.2',
    date: '2024-12-15',
    changes: [
      'Chip delete icon styled to match',
    ],
  },
  {
    version: '2.8.1',
    date: '2024-12-15',
    changes: [
      'Auto backup after each game',
      'Backup type labels',
    ],
  },
  {
    version: '2.8.0',
    date: '2024-12-15',
    changes: [
      'Delete confirmation dialogs',
    ],
  },
  {
    version: '2.7.9',
    date: '2024-12-15',
    changes: [
      'Forecast: sentences match direction',
      'Longer + 100+ unique lines',
    ],
  },
  {
    version: '2.7.8',
    date: '2024-12-15',
    changes: [
      'Settings: unified player edit',
      'Cleaner backup section',
    ],
  },
  {
    version: '2.7.7',
    date: '2024-12-15',
    changes: [
      'Settings: Players tab first',
      'Tabs styled like Statistics',
    ],
  },
  {
    version: '2.7.6',
    date: '2024-12-15',
    changes: [
      'Settings: edit player names',
    ],
  },
  {
    version: '2.7.5',
    date: '2024-12-15',
    changes: [
      'Forecast: 100+ sentence options',
      '15% surprise predictions',
    ],
  },
  {
    version: '2.7.4',
    date: '2024-12-15',
    changes: [
      'Settings tabs wrap (no scroll)',
    ],
  },
  {
    version: '2.7.3',
    date: '2024-12-15',
    changes: [
      'Settings: player type column',
      'Choose type when adding',
      'Toggle for existing',
    ],
  },
  {
    version: '2.7.2',
    date: '2024-12-15',
    changes: [
      'Forecast sentences in Hebrew',
    ],
  },
  {
    version: '2.7.1',
    date: '2024-12-15',
    changes: [
      'Settings: tabs added',
    ],
  },
  {
    version: '2.7.0',
    date: '2024-12-15',
    changes: [
      'New: Forecast on New Game',
      'Profit/loss prediction',
      'Funny sentences per player',
      'WhatsApp share',
    ],
  },
  {
    version: '2.6.0',
    date: '2024-12-15',
    changes: [
      'New: Backup & Restore',
      'Auto-backup on Sundays',
      'Keeps last 4 backups',
    ],
  },
  {
    version: '2.5.6',
    date: '2024-12-15',
    changes: [
      'Game Details simplified',
      'Total Rebuys in header',
    ],
  },
  {
    version: '2.5.5',
    date: '2024-12-15',
    changes: [
      'Total Rebuys in summary',
    ],
  },
  {
    version: '2.5.4',
    date: '2024-12-15',
    changes: [
      'Game Details fits screen',
    ],
  },
  {
    version: '2.5.3',
    date: '2024-12-15',
    changes: [
      'Restored Chips column',
    ],
  },
  {
    version: '2.5.2',
    date: '2024-12-15',
    changes: [
      'Removed Chips column',
    ],
  },
  {
    version: '2.5.1',
    date: '2024-12-15',
    changes: [
      'Profit column no wrap',
    ],
  },
  {
    version: '2.5.0',
    date: '2024-12-15',
    changes: [
      'Use stored finalValue',
    ],
  },
  {
    version: '2.4.9',
    date: '2024-12-15',
    changes: [
      'Fix: chip display fallback',
    ],
  },
  {
    version: '2.4.8',
    date: '2024-12-15',
    changes: [
      'Game Details: screenshot share',
    ],
  },
  {
    version: '2.4.7',
    date: '2024-12-15',
    changes: [
      'Table width fits container',
    ],
  },
  {
    version: '2.4.6',
    date: '2024-12-15',
    changes: [
      'Chips column: chips not shekels',
    ],
  },
  {
    version: '2.4.5',
    date: '2024-12-15',
    changes: [
      'Historical import: Dec-6 2024',
    ],
  },
  {
    version: '2.4.4',
    date: '2024-12-14',
    changes: [
      'Sort tabs equally spread',
    ],
  },
  {
    version: '2.4.3',
    date: '2024-12-14',
    changes: [
      'Fix: small transfers no double',
      'Settlements + Small Amounts split',
    ],
  },
  {
    version: '2.4.2',
    date: '2024-12-14',
    changes: [
      'Sort buttons layout fix',
    ],
  },
  {
    version: '2.4.1',
    date: '2024-12-14',
    changes: [
      'Stats-only PIN (9876)',
    ],
  },
  {
    version: '2.4.0',
    date: '2024-12-14',
    changes: [
      'Permanent vs guest player types',
      'Settings + game flow toggles',
    ],
  },
  {
    version: '2.3.9',
    date: '2024-12-14',
    changes: [
      'Stats: multi-select player filter',
    ],
  },
  {
    version: '2.3.8',
    date: '2024-12-14',
    changes: [
      'Total Rebuys text in white',
    ],
  },
  {
    version: '2.3.7',
    date: '2024-12-14',
    changes: [
      'Enriched player statistics',
      'Avg performance records',
      'Most/least wins records',
    ],
  },
  {
    version: '2.3.6',
    date: '2024-12-14',
    changes: [
      'Restored progress bar format',
    ],
  },
  {
    version: '2.3.5',
    date: '2024-12-14',
    changes: [
      'Stats: loss colors red',
      'Removed confusing streaks',
      'Cold Streak red color',
    ],
  },
  {
    version: '2.3.4',
    date: '2024-12-14',
    changes: [
      'Chip entry: less empty space',
    ],
  },
  {
    version: '2.3.3',
    date: '2024-12-14',
    changes: [
      'Removed Reset Statistics',
      'Medal + number on same line',
    ],
  },
  {
    version: '2.3.2',
    date: '2024-12-14',
    changes: [
      'Restored Records view',
      'Current streaks',
      'All-time leaders',
      'Individual view trend',
    ],
  },
  {
    version: '2.3.1',
    date: '2024-12-14',
    changes: [
      'Restored chip-page player selector',
      'Done auto-advances',
    ],
  },
  {
    version: '2.3.0',
    date: '2024-12-14',
    changes: [
      'Major fix: Vercel rewrites',
      'Loading states on game screens',
      'Catch-all route',
      '2-column chip grid',
    ],
  },
  {
    version: '2.2.9',
    date: '2024-12-14',
    changes: [
      'Version on PIN screen',
    ],
  },
  {
    version: '2.2.8',
    date: '2024-12-14',
    changes: [
      'Stats: Table + Individual only',
    ],
  },
  {
    version: '2.2.7',
    date: '2024-12-14',
    changes: [
      'Stats: Table is default',
    ],
  },
  {
    version: '2.2.6',
    date: '2024-12-14',
    changes: [
      'Progress bar: 28px + visible bg',
    ],
  },
  {
    version: '2.2.5',
    date: '2024-12-14',
    changes: [
      'Removed Reset All Statistics',
    ],
  },
  {
    version: '2.2.4',
    date: '2024-12-14',
    changes: [
      'Progress bar: 36px + chip count',
    ],
  },
  {
    version: '2.2.3',
    date: '2024-12-14',
    changes: [
      'Bottom bar flows with content',
    ],
  },
  {
    version: '2.2.2',
    date: '2024-12-14',
    changes: [
      'Version on PIN login screen',
    ],
  },
  {
    version: '1.9.4',
    date: '2024-12-14',
    changes: [
      'Summary headers: Chips, Rebuy',
    ],
  },
  {
    version: '1.9.3',
    date: '2024-12-14',
    changes: [
      'Updated chips/rebuy icons',
    ],
  },
  {
    version: '1.9.2',
    date: '2024-12-14',
    changes: [
      'Centered Home + Share buttons',
    ],
  },
  {
    version: '1.9.1',
    date: '2024-12-14',
    changes: [
      'Updated PIN code',
    ],
  },
  {
    version: '1.9.0',
    date: '2024-12-14',
    changes: [
      'PIN lock screen',
      'Session persists until close',
    ],
  },
  {
    version: '1.8.0',
    date: '2024-12-14',
    changes: [
      'Neutral +/- buttons',
      'Cleaner top counter',
    ],
  },
  {
    version: '1.7.8',
    date: '2024-12-14',
    changes: [
      'Changelog: latest only by default',
    ],
  },
  {
    version: '1.7.7',
    date: '2024-12-14',
    changes: [
      'Player tiles: even grid',
    ],
  },
  {
    version: '1.7.6',
    date: '2024-12-14',
    changes: [
      'Larger player tiles',
    ],
  },
  {
    version: '1.7.5',
    date: '2024-12-14',
    changes: [
      'More tile spacing',
    ],
  },
  {
    version: '1.7.4',
    date: '2024-12-14',
    changes: [
      'Progress red/orange longer',
      'Summary card visible early',
    ],
  },
  {
    version: '1.7.3',
    date: '2024-12-14',
    changes: [
      'Done allowed at 0 chips',
      'Removed long-press rapid increment',
    ],
  },
  {
    version: '1.7.2',
    date: '2024-12-14',
    changes: [
      'Progress bar: gradient colors',
    ],
  },
  {
    version: '1.7.1',
    date: '2024-12-14',
    changes: [
      'Progress bar at absolute bottom',
    ],
  },
  {
    version: '1.7.0',
    date: '2024-12-14',
    changes: [
      'Fixed-bottom progress bar',
    ],
  },
  {
    version: '1.6.3',
    date: '2024-12-14',
    changes: [
      'Compact player selection',
      'Start Game button visible',
    ],
  },
  {
    version: '1.6.2',
    date: '2024-12-14',
    changes: [
      'Visible Done button',
    ],
  },
  {
    version: '1.6.1',
    date: '2024-12-14',
    changes: [
      'Fix: chip counting blank screen',
    ],
  },
  {
    version: '1.6.0',
    date: '2024-12-14',
    changes: [
      'Collapsible player cards',
      'Floating progress bar',
    ],
  },
  {
    version: '1.5.1',
    date: '2024-12-14',
    changes: [
      'Removed winner box',
    ],
  },
  {
    version: '1.5.0',
    date: '2024-12-14',
    changes: [
      'Long-press rapid +/-',
      'Numpad modal for chip count',
    ],
  },
  {
    version: '1.4.1',
    date: '2024-12-14',
    changes: [
      'Smaller winner box',
    ],
  },
  {
    version: '1.4.0',
    date: '2024-12-14',
    changes: [
      'WhatsApp share: screenshot',
      'Native share on mobile',
    ],
  },
  {
    version: '1.3.0',
    date: '2024-12-14',
    changes: [
      'Rebuys: count only',
      'Mobile-friendly table',
      'WhatsApp export redesign',
    ],
  },
  {
    version: '1.2.0',
    date: '2024-12-14',
    changes: [
      'Total chips column',
      'Total rebuy column',
      'Both in WhatsApp export',
    ],
  },
  {
    version: '1.1.0',
    date: '2024-12-14',
    changes: [
      'Versioning system',
      'Changelog in Settings',
    ],
  },
  {
    version: '1.0.0',
    date: '2024-12-01',
    changes: [
      'Initial release',
      'Game management',
      'Player tracking',
      'Chip calculations',
      'History and statistics',
    ],
  },
];
