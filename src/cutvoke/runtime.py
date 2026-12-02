"""Read-only runtime identity and checks used by CLI, Web and MCP."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import threading
import urllib.error
import urllib.request

_freshness_lock = threading.Lock()
_freshness_cache = {}


def engine_source_files(package: Path) -> list[Path]:
    """Include every engine area without scanning large bundled media trees."""
    files = list(package.glob('*.py'))
    for area in ('domain', 'editing', 'rendering', 'storage', 'interfaces', 'refilm'):
        area_dir = package / area
        if area_dir.is_dir():
            files += list(area_dir.glob('*.py'))
    return files + list((package / 'catalogs').glob('*.json'))


def runtime_status(loaded: dict) -> dict:
    """Compare running code with disk; never advertise unloaded capabilities.

    Stat checks are cheap on polling requests. Hash bytes only after a source
    or Web build changes. A supervised MCP connection replaces workers; direct
    services still need a restart. Python modules are never hot-reloaded.
    """
    package = Path(__file__).resolve().parent
    files = engine_source_files(package)
    web = web_directory()
    if web:
        files += [p for p in web.rglob('*') if p.is_file()]
    if getattr(sys, 'frozen', False):
        files.append(Path(sys.executable))
    try:
        signature = tuple((str(p), p.stat().st_size, p.stat().st_mtime_ns) for p in sorted(files))
        with _freshness_lock:
            if _freshness_cache.get('signature') != signature:
                _freshness_cache.update(signature=signature, fingerprint=source_fingerprint())
            current = _freshness_cache['fingerprint']
    except OSError:
        current = None
    outdated = current != loaded.get('sourceFingerprint')
    return {**loaded, 'currentSourceFingerprint': current,
            'restartRequired': outdated, 'status': 'outdated' if outdated else 'current'}


def restart_error(status: dict) -> dict:
    return {'code': 'RUNTIME_RESTART_REQUIRED', 'retryable': False, 'committed': False,
            'message': 'CutVoke source changed after this process started. Finish or cancel running jobs, restart this service and reconnect the MCP client before requesting schemas or editing.',
            'runtime': status,
            'recovery': {'action': 'restart_and_reconnect',
                         'tools': ['runtime'], 'retrySameCommand': False}}


def web_directory() -> Path | None:
    package = Path(__file__).resolve().parent
    for candidate in (package / 'web', package.parent.parent / '.artifacts' / 'web'):
        if (candidate / 'index.html').is_file():
            return candidate
    return None


def source_fingerprint() -> str:
    package = Path(__file__).resolve().parent
    files = engine_source_files(package)
    digest = hashlib.sha256()
    if getattr(sys, "frozen", False):
        # PyInstaller stores compiled Python in the executable, not .py
        # files. Include it so backend-only updates invalidate old services.
        digest.update(b"frozen-executable\0")
        with Path(sys.executable).open("rb") as executable:
            while block := executable.read(1024 * 1024):
                digest.update(block)
    for path in sorted(files):
        digest.update(path.relative_to(package).as_posix().encode('utf-8'))
        digest.update(b'\0')
        digest.update(path.read_bytes())
    web = web_directory()
    if web:
        for path in sorted(p for p in web.rglob('*') if p.is_file()):
            digest.update(('web/' + path.relative_to(web).as_posix()).encode('utf-8'))
            digest.update(b'\0')
            digest.update(path.read_bytes())
    return digest.hexdigest()


def runtime_identity(data_path: str | None = None) -> dict:
    from cutvoke import __version__
    package = Path(__file__).resolve().parent
    web = web_directory()
    result = {
        'application': 'cutvoke', 'version': __version__,
        'sourceFingerprint': source_fingerprint(), 'processId': os.getpid(),
        'pythonExecutable': sys.executable, 'packageDirectory': str(package),
        'webDirectory': str(web) if web else None,
    }
    if data_path:
        resolved = str(Path(data_path).expanduser().resolve())
        result.update(dataPath=resolved, dataDirectory=str(Path(resolved).parent))
    return result


def diagnose_environment(*, mcp_only: bool = False) -> dict:
    from cutvoke.rendering.media_executable import media_tool_status
    checks = []
    for name in ('ffmpeg', 'ffprobe'):
        status = media_tool_status(name)
        check = {'name': name, 'required': True, 'ok': status['path'] is not None, **status}
        if not check['ok']:
            check['message'] = f'Install a working {name} and add its bin directory to PATH.'
        checks.append(check)
    ffmpeg = checks[0]['path']
    gpu_encoders = {'h264_nvenc': False, 'h264_vaapi': False, 'libx264': False}
    if ffmpeg and checks[0]['ok']:
        for option, required_names in (('-encoders', ('libx264', 'aac')),
                                       ('-filters', ('overlay', 'drawtext', 'subtitles', 'xfade', 'lut3d', 'loudnorm', 'sidechaincompress'))):
            try:
                completed = subprocess.run([ffmpeg, '-hide_banner', option], capture_output=True,
                                           text=True, errors='replace', timeout=10)
                output = completed.stdout + completed.stderr
                for name in required_names:
                    checks.append({'name': f'ffmpeg:{name}', 'required': True,
                                   'ok': completed.returncode == 0 and name in output})
                if option == '-encoders' and completed.returncode == 0:
                    for enc in ('h264_nvenc', 'h264_vaapi', 'libx264'):
                        gpu_encoders[enc] = enc in output
                    for opt_enc in ('h264_nvenc', 'h264_vaapi', 'libvpx-vp9', 'prores_ks'):
                        checks.append({'name': f'ffmpeg:encoder:{opt_enc}', 'required': False,
                                       'ok': opt_enc in output})
            except (OSError, subprocess.TimeoutExpired) as exc:
                checks.append({'name': f'ffmpeg:{option}', 'required': True,
                               'ok': False, 'message': str(exc)})
        try:
            bconf = subprocess.run([ffmpeg, '-hide_banner', '-buildconf'], capture_output=True,
                                   text=True, errors='replace', timeout=10)
            bconf_out = bconf.stdout + bconf.stderr
            for lib in ('libfreetype', 'libharfbuzz'):
                checks.append({'name': f'ffmpeg:{lib}', 'required': False,
                               'ok': bconf.returncode == 0 and lib in bconf_out})
        except (OSError, subprocess.TimeoutExpired):
            pass

    # Node 22+ check for Remotion / Web UI
    import shutil as _shutil
    node_path = _shutil.which('node')
    node_version = None
    node_ok = False
    if node_path:
        try:
            nproc = subprocess.run([node_path, '--version'], capture_output=True, text=True, timeout=5)
            if nproc.returncode == 0:
                node_version = nproc.stdout.strip()
                major = int(node_version.lstrip('v').split('.', 1)[0])
                node_ok = major >= 22
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    checks.append({'name': 'node>=22', 'required': False, 'ok': node_ok,
                   'path': node_path, 'version': node_version,
                   'message': 'Node.js 22+ is recommended for Remotion overlays and React UI builds.'})

    # DeepFilterNet3 CLI check
    df_path = _shutil.which('deep-filter')
    checks.append({'name': 'deep-filter', 'required': False, 'ok': df_path is not None,
                   'path': df_path,
                   'message': 'Optional DeepFilterNet3 CLI for 48 kHz delay-compensated denoising (falls back to FFmpeg afftdn).'})

    checks.append({'name': 'cryptography', 'required': True,
                   'ok': importlib.util.find_spec('cryptography') is not None,
                   'message': 'Install CutVoke using pip install -e . or its wheel.'})
    checks.append({'name': 'fontTools', 'required': True,
                   'ok': importlib.util.find_spec('fontTools') is not None,
                   'message': 'Required for matching caption font weights in preview and export.'})
    checks.append({'name': 'web-editor', 'required': not mcp_only,
                   'ok': web_directory() is not None,
                   'message': 'Required for the browser editor; optional for MCP-only use. For a source checkout, run npm ci and npm run build in apps/editor.'})
    package = Path(__file__).resolve().parent
    for relative in ('catalogs/builtin_presets.json', 'catalogs/builtin_stickers.json',
                     'catalogs/builtin_resource_pack.json'):
        checks.append({'name': relative, 'required': True,
                       'ok': (package / relative).is_file()})
    return {
        'ok': all(check['ok'] for check in checks if check['required']),
        'platform': platform.platform(), 'python': platform.python_version(),
        'node': node_version,
        'ffmpeg': ffmpeg, 'ffprobe': checks[1]['path'], 'checks': checks,
        'gpuEncoders': gpu_encoders,
        'deepFilterNet': df_path,
        'profile': 'mcp-only' if mcp_only else 'editor',
        'runtime': runtime_identity(),
        'optionalDependencies': {name: importlib.util.find_spec(module) is not None
                                 for name, module in (('asr', 'faster_whisper'),
                                                      ('onnxruntime', 'onnxruntime'),
                                                      ('person', 'mediapipe'))},
    }


def check_running_service(host: str, port: int, data_path: str) -> dict:
    expected = runtime_identity(data_path)
    base = f'http://{host}:{port}'
    headers = ({'X-CutVoke-Token': os.environ['CUTVOKE_TOKEN']}
               if os.environ.get('CUTVOKE_TOKEN') else {})
    try:
        with urllib.request.urlopen(urllib.request.Request(base + '/api/v1/runtime', headers=headers), timeout=2) as response:
            running = json.load(response)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            try:
                with urllib.request.urlopen(urllib.request.Request(base + '/api/v1/capabilities', headers=headers), timeout=2) as response:
                    caps = json.load(response)
                if isinstance(caps, dict) and 'commands' in caps:
                    return {'ok': False, 'status': 'legacy_service', 'url': base,
                            'message': 'A CutVoke service without runtime identity is already running. Stop its own launch window and start again, or select another CUTVOKE_PORT.'}
            except (OSError, ValueError):
                pass
        return {'ok': False, 'status': 'port_in_use', 'url': base,
                'message': f'Port {port} is occupied or requires authentication (HTTP {exc.code}); use its configured token or another CUTVOKE_PORT.'}
    except (OSError, ValueError) as exc:
        # Refused connections mean this launcher can start a service. A live
        # endpoint returning non-JSON is an occupied port, not a free port.
        if isinstance(exc, ValueError):
            return {'ok': False, 'status': 'port_in_use', 'url': base,
                    'message': 'The runtime endpoint did not return JSON.'}
        import socket
        with socket.socket() as connection:
            connection.settimeout(1)
            if connection.connect_ex((host, port)) == 0:
                return {'ok': False, 'status': 'port_in_use', 'url': base,
                        'message': 'The port is listening but its runtime identity could not be read.'}
        return {'ok': True, 'status': 'not_running', 'url': base}
    if not isinstance(running, dict) or running.get('application') != 'cutvoke':
        return {'ok': False, 'status': 'port_in_use', 'url': base,
                'message': 'The port is occupied by an unidentified application.'}
    if os.path.normcase(running.get('dataPath', '')) != os.path.normcase(expected['dataPath']):
        status = 'different_data'
    elif running.get('sourceFingerprint') != expected['sourceFingerprint']:
        status = 'outdated_service'
    else:
        status = 'current'
    return {'ok': status == 'current', 'status': status, 'url': base,
            'running': running, 'expected': expected,
            'message': ('Reuse the current CutVoke service.' if status == 'current' else
                        f'Running CutVoke PID {running.get("processId")} uses different data or an older build. Stop its own launch window and restart, or choose another CUTVOKE_PORT.')}
