export function isEmail(address: string): boolean {
  return /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(address) && address.length <= 254;
}
