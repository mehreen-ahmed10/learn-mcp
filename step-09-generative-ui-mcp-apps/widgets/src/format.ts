// How every widget writes money and dates.

const pkr = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: "stripIfInteger" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** 12340 becomes "12,340", and 9875.5 becomes "9,875.50". */
export const money = (amount: number) => pkr.format(amount);
/** "2026-03-31" becomes "31 Mar 2026". */
export const showDay = (date: string) => day.format(new Date(date));
/** "2026-03" becomes "Mar 2026". */
export const showMonth = (date: string) => month.format(new Date(`${date}-01`));
