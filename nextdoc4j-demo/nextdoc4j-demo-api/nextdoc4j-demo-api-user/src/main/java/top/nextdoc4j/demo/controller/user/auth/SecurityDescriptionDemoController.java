package top.nextdoc4j.demo.controller.user.auth;

import cn.dev33.satoken.annotation.SaIgnore;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.security.SecurityRequirements;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import top.nextdoc4j.demo.core.model.base.R;

/**
 * 文档认证声明示例。
 *
 * <p>仅演示 OpenAPI security 的声明方式，不实现业务登录或鉴权。</p>
 */
@Tag(name = "鉴权描述示例", description = "演示显式匿名、路径排除、默认继承与显式认证在文档中的 security 声明")
@RestController
@RequestMapping("/api/security-demo")
public class SecurityDescriptionDemoController {

    /**
     * 显式匿名：空 {@link SecurityRequirements} 会生成 {@code security: []}。
     *
     * @return 说明文本
     */
    @Operation(operationId = "securityDemoAnonymous", summary = "显式匿名",
        description = "使用空的 @SecurityRequirements 声明 security 为空数组，不继承文档级默认鉴权")
    @SecurityRequirements
    @GetMapping("/anonymous")
    public R<String> anonymous() {
        return R.ok("该接口在文档中显式声明为匿名");
    }

    /**
     * 路径排除：{@code @SaIgnore} 由安全插件识别并显式声明为匿名。
     *
     * @return 说明文本
     */
    @SaIgnore
    @Operation(operationId = "securityDemoSaIgnore", summary = "@SaIgnore 排除",
        description = "方法标记 @SaIgnore 后由安全插件识别为排除路径，文档中显式声明为匿名")
    @GetMapping("/sa-ignore")
    public R<String> saIgnore() {
        return R.ok("该接口通过 @SaIgnore 排除鉴权");
    }

    /**
     * 默认继承：未声明 security 时由文档定制器补充默认鉴权。
     *
     * @return 说明文本
     */
    @Operation(operationId = "securityDemoInherited", summary = "默认继承",
        description = "未声明 security，文档定制器为接口补充 Authorization 默认鉴权")
    @GetMapping("/inherited")
    public R<String> inherited() {
        return R.ok("该接口未声明 security，使用默认鉴权");
    }

    /**
     * 显式认证：已有 {@link SecurityRequirement} 不会被默认值覆盖。
     *
     * @return 说明文本
     */
    @Operation(operationId = "securityDemoAuthenticated", summary = "显式认证",
        description = "通过 @SecurityRequirement 显式声明 Authorization 鉴权，已有声明不会被覆盖",
        security = @SecurityRequirement(name = "Authorization"))
    @GetMapping("/authenticated")
    public R<String> authenticated() {
        return R.ok("该接口显式声明 Authorization 鉴权");
    }
}
