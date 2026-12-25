import {isIP} from 'node:net';
import {buildMessage, ValidateBy, ValidationOptions} from 'class-validator';

const URI_NAME_CHARACTER = String.raw`(?:[a-z\d._~!$&'()*+,;=-]|%[\da-f]{2})`;
const URI_PATH_CHARACTER = `(?:${URI_NAME_CHARACTER}|[:@])`;
const HTTP_URI_PATTERN = new RegExp(
  String.raw`^https?://(?:(?:${URI_NAME_CHARACTER}|:)*@)?`
  + String.raw`(?:${URI_NAME_CHARACTER}+|\[([a-z\d._~!$&'()*+,;=:-]+)\])(?::\d*)?`
  + String.raw`(?:/(?:${URI_PATH_CHARACTER}|/)*)?`
  + String.raw`(?:\?(?:${URI_PATH_CHARACTER}|[/?])*)?`
  + String.raw`(?:#(?:${URI_PATH_CHARACTER}|[/?])*)?$`, 'i');
const IPV_FUTURE_PATTERN = /^v[\da-f]+\.[a-z\d._~!$&'()*+,;=:-]+$/i;

function isHttpUri(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const match = HTTP_URI_PATTERN.exec(value);
  // $ может совпасть перед завершающим переводом строки.
  if (!match || match[0].length !== value.length) {
    return false;
  }
  const ipLiteral = match[1];
  return ipLiteral === undefined || isIP(ipLiteral) === 6 || IPV_FUTURE_PATTERN.test(ipLiteral);
}

export function IsHttpUri(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy({
    name: 'isHttpUri',
    validator: {
      validate: isHttpUri,
      defaultMessage: buildMessage((prefix) => `${prefix}$property must be a valid HTTP(S) URI`, options)
    }
  }, options);
}
