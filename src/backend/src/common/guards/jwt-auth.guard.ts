import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}

/**
 * JWT 可选鉴权：携带有效 token 时解析出 req.user，未携带或 token 无效时
 * 按匿名请求继续处理。用于公共可读、登录后可看到家庭私有数据的接口。
 */
@Injectable()
export class OptionalJwtAuthGuard extends JwtAuthGuard {
  handleRequest<TUser = any>(err: any, user: any): TUser {
    if (err || !user) {
      return null as any;
    }
    return user;
  }
}
