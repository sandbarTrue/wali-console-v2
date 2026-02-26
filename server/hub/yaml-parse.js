/**
 * 轻量 YAML 解析器
 * 只支持项目配置文件需要的子集：string, number, boolean, object, array
 * 不引入外部依赖
 */

function parse(text) {
  const lines = text.split('\n');
  return parseObject(lines, 0, 0).value;
}

function parseObject(lines, startIdx, baseIndent) {
  const obj = {};
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    const stripped = line.replace(/\s*#.*$/, ''); // 去注释

    if (stripped.trim() === '' || stripped.trim().startsWith('#')) {
      i++;
      continue;
    }

    const indent = line.search(/\S/);
    if (indent < baseIndent) break; // 退出当前层
    if (indent > baseIndent && i > startIdx) break; // 子层级

    // array item
    if (stripped.trim().startsWith('- ')) {
      break; // 由调用方处理
    }

    const match = stripped.match(/^(\s*)(\w[\w.-]*)\s*:\s*(.*)/);
    if (!match) {
      i++;
      continue;
    }

    const key = match[2];
    const valueStr = match[3].trim();

    if (valueStr === '' || valueStr === '|') {
      // 可能是嵌套对象或数组
      const nextNonEmpty = findNextNonEmpty(lines, i + 1);
      if (nextNonEmpty < lines.length) {
        const nextIndent = lines[nextNonEmpty].search(/\S/);
        if (nextIndent > indent) {
          if (lines[nextNonEmpty].trim().startsWith('- ')) {
            const arr = parseArray(lines, nextNonEmpty, nextIndent);
            obj[key] = arr.value;
            i = arr.nextIdx;
          } else {
            const sub = parseObject(lines, nextNonEmpty, nextIndent);
            obj[key] = sub.value;
            i = sub.nextIdx;
          }
          continue;
        }
      }
      obj[key] = null;
      i++;
    } else {
      obj[key] = parseValue(valueStr);
      i++;
    }
  }

  return { value: obj, nextIdx: i };
}

function parseArray(lines, startIdx, baseIndent) {
  const arr = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    const stripped = line.replace(/\s*#.*$/, '');

    if (stripped.trim() === '' || stripped.trim().startsWith('#')) {
      i++;
      continue;
    }

    const indent = line.search(/\S/);
    if (indent < baseIndent) break;

    if (!stripped.trim().startsWith('- ')) break;

    const afterDash = stripped.trim().slice(2).trim();

    if (afterDash === '' || afterDash.match(/^\w[\w.-]*\s*:/)) {
      // object item in array
      if (afterDash.match(/^\w[\w.-]*\s*:/)) {
        // Inline first key: "- id: main"
        const obj = {};
        const m = afterDash.match(/^(\w[\w.-]*)\s*:\s*(.*)/);
        if (m) {
          obj[m[1]] = parseValue(m[2].trim());
        }
        // Continue with more keys at deeper indent
        const nextLine = i + 1;
        if (nextLine < lines.length) {
          const nextIndent = lines[nextLine].search(/\S/);
          if (nextIndent > indent) {
            const sub = parseObject(lines, nextLine, nextIndent);
            Object.assign(obj, sub.value);
            i = sub.nextIdx;
          } else {
            i++;
          }
        } else {
          i++;
        }
        arr.push(obj);
      } else {
        i++;
      }
    } else {
      arr.push(parseValue(afterDash));
      i++;
    }
  }

  return { value: arr, nextIdx: i };
}

function parseValue(str) {
  if (str === '') return null;
  // quoted string
  if ((str.startsWith('"') && str.endsWith('"')) || (str.startsWith("'") && str.endsWith("'"))) {
    return str.slice(1, -1);
  }
  // boolean
  if (str === 'true') return true;
  if (str === 'false') return false;
  // null
  if (str === 'null' || str === '~') return null;
  // number
  if (/^-?\d+(\.\d+)?$/.test(str)) return Number(str);
  // plain string
  return str;
}

function findNextNonEmpty(lines, startIdx) {
  let i = startIdx;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed !== '' && !trimmed.startsWith('#')) return i;
    i++;
  }
  return i;
}

module.exports = { parse };
