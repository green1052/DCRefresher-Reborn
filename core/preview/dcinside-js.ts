import type {CommentRcKey} from "@/core/messaging/protocol";

/** 디시 JS에서 옮긴 값. 디시가 바꾸면 여기부터 따라 바꿉니다. */

/** 디시콘, 글자콘은 예전 키를 그대로 씁니다. */
export const ICON_SITE_KEY = "6Lc-Fr0UAAAAAOdqLYqPy53MxlRMIXpNXFvBliwI";
/** comment.js가 없는 곳에서도 돌게 옮겨 두며, rc_key와 같은 쌍이어야 합니다. */
export const COMMENT_SITE_KEYS: Record<CommentRcKey, string> = {
    new: "6LfrAuMtAAAAABXdEPC0ZSItQjLjlt2lC4jo3VNX",
    new3: "6LcjA-MtAAAAAIdgo8TKvID6HS34Ac9AkzRjuJfY"
};

/** 디시 _d()의 알파벳 (common.js). 표준 base64 알파벳을 섞은 것입니다. */
const D_ALPHABET = "yL/M=zNa0bcPQdReSfTgUhViWjXkYIZmnpo+qArOBslCt2D3uE4Fv5G6wH178xJ9K";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";

/** 섞인 알파벳을 표준으로 바꿔 base64로 풉니다(s 플래그로 개행도 버립니다). */
export const decodeD = (value: string): string => atob(value.replace(/./gs, (c) => BASE64[D_ALPHABET.indexOf(c)] ?? ""));
