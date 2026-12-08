#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
entry.py — 地图比例尺项目的独立图形入口启动器（纯标准库，无需联网、无需安装依赖）。

在项目根目录运行：
    python3 entry.py
或双击 / 执行：
    ./启动图形入口.sh

它在本机起一个静态文件服务器并自动打开浏览器到工作台入口页 index.html。
页面中的“独立复算”按钮会读取 data/verification_report.json；
也可以另开终端运行 python3 -I tools/verify_distances.py 重新生成该报告。
"""

import argparse
import functools
import http.server
import os
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def parse_args(argv):
    p = argparse.ArgumentParser(
        description='海岸山谷地图比例尺工作台 — 独立图形入口本地服务器')
    p.add_argument('--host', default='127.0.0.1', help='监听地址（默认 127.0.0.1）')
    p.add_argument('--port', type=int, default=8765, help='监听端口（默认 8765）')
    p.add_argument('--no-browser', action='store_true', help='不自动打开浏览器')
    return p.parse_args(argv)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        # 只记录简洁的请求行，避免刷屏
        sys.stdout.write('  %s %s\n' % (self.command, self.path))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def main(argv=None):
    args = parse_args(argv if argv is not None else sys.argv[1:])
    url = 'http://%s:%d/index.html' % ('localhost' if args.host in ('127.0.0.1', 'localhost') else args.host, args.port)

    handler = functools.partial(QuietHandler)
    try:
        server = http.server.ThreadingHTTPServer((args.host, args.port), handler)
    except OSError as exc:
        print('无法在 %s:%d 启动服务：%s' % (args.host, args.port, exc))
        print('可改用其他端口：python3 entry.py --port 8800')
        return 1

    print('=' * 64)
    print('  海岸山谷地图比例尺工作台 · 独立图形入口')
    print('  项目目录：%s' % ROOT)
    print('  入口地址：%s' % url)
    print('  独立复算：python3 -I tools/verify_distances.py')
    print('  按 Ctrl+C 停止服务')
    print('=' * 64)

    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止图形入口服务。')
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
