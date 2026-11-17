/*
 * Copyright (c) 2025-present echo. All Rights Reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * This file is part of the NextDoc4j project.
 */
package top.nextdoc4j.security.schemes.customizer;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.springdoc.core.customizers.GlobalOpenApiCustomizer;
import org.springframework.util.AntPathMatcher;
import top.nextdoc4j.security.core.enhancer.NextDoc4jPathExcluder;

import java.util.*;

/**
 * NextDoc4j 安全插件全局 OpenApi 定制器
 *
 * @author echo
 * @since 1.1.3
 */
public class NextDoc4jSecurityCustomizer implements GlobalOpenApiCustomizer {

    private final Components components;
    private final List<NextDoc4jPathExcluder> nextDoc4jPathExcluders;
    private final AntPathMatcher pathMatcher = new AntPathMatcher();

    public NextDoc4jSecurityCustomizer(Components components, List<NextDoc4jPathExcluder> nextDoc4jPathExcluders) {
        this.components = components;
        // 按优先级排序
        this.nextDoc4jPathExcluders = nextDoc4jPathExcluders.stream()
            .sorted(Comparator.comparingInt(NextDoc4jPathExcluder::getOrder))
            .toList();
    }

    @Override
    public void customise(OpenAPI openApi) {
        // OpenAPI 分组鉴权配置
        configureGlobalSecurity(openApi);
        // 接口级别鉴权配置
        configureOperationSecurity(openApi);
    }

    /**
     * 配置 OpenAPI 全局安全认证（分组级别）
     * 对应原 openApi Bean 中的全局 SecurityRequirement 配置
     */
    private void configureGlobalSecurity(OpenAPI openApi) {
        if (components == null) {
            return;
        }

        Map<String, SecurityScheme> securitySchemeMap = components.getSecuritySchemes();
        if (securitySchemeMap == null || securitySchemeMap.isEmpty()) {
            return;
        }

        // 确保 OpenAPI 有 Components 对象
        if (openApi.getComponents() == null) {
            openApi.components(new Components());
        }

        // 只设置 SecuritySchemes
        openApi.getComponents().setSecuritySchemes(securitySchemeMap);
        // 重复执行定制时不再累加相同的全局安全要求
        if (hasSecurityRequirement(openApi.getSecurity(), securitySchemeMap.keySet())) {
            return;
        }
        // 添加全局安全要求
        SecurityRequirement securityRequirement = new SecurityRequirement();
        securitySchemeMap.keySet().forEach(securityRequirement::addList);
        openApi.addSecurityItem(securityRequirement);
    }

    /**
     * 配置每个接口的安全认证（接口级别）
     * 对应原 globalOpenApiCustomizer Bean 中的逐个接口添加鉴权
     */
    private void configureOperationSecurity(OpenAPI openApi) {
        // 没有路径直接返回
        if (openApi.getPaths() == null) {
            return;
        }

        if (components == null) {
            return;
        }

        Map<String, SecurityScheme> securitySchemeMap = components.getSecuritySchemes();
        if (securitySchemeMap == null || securitySchemeMap.isEmpty()) {
            return;
        }
        Set<String> securitySchemeNames = securitySchemeMap.keySet();

        // 收集所有需要排除的路径
        Set<String> excludedPaths = collectExcludedPaths();

        // 为未声明鉴权的接口添加默认鉴权；排除路径显式声明为匿名
        openApi.getPaths().forEach((path, pathItem) -> {
            // 排除规则在文档中显式声明匿名，优先级高于接口上的鉴权声明
            boolean excluded = isPathExcluded(path, excludedPaths);

            pathItem.readOperations().forEach(operation -> {
                if (excluded) {
                    operation.setSecurity(Collections.emptyList());
                    return;
                }
                // 未声明（null）才补默认值；空列表表示显式匿名，非空列表是显式要求，均保留
                if (operation.getSecurity() != null) {
                    return;
                }
                SecurityRequirement securityRequirement = new SecurityRequirement();
                securitySchemeNames.forEach(securityRequirement::addList);
                operation.addSecurityItem(securityRequirement);
            });
        });
    }

    /**
     * 收集所有需要排除的路径（通过所有 NextDoc4jPathExcluder 插件）
     *
     * @return 排除路径集合，支持通配符
     */
    private Set<String> collectExcludedPaths() {
        Set<String> excludedPaths = new HashSet<>();

        if (nextDoc4jPathExcluders == null || nextDoc4jPathExcluders.isEmpty()) {
            return excludedPaths;
        }

        // 遍历所有排除器，收集排除路径
        for (NextDoc4jPathExcluder excluder : nextDoc4jPathExcluders) {
            Set<String> paths = excluder.getExcludedPaths();
            if (paths != null && !paths.isEmpty()) {
                excludedPaths.addAll(paths);
            }
        }

        return excludedPaths;
    }

    /**
     * 检查路径是否在排除列表中（支持 Ant 风格通配符）
     *
     * @param path          当前路径
     * @param excludedPaths 排除路径集合
     * @return 是否匹配排除规则
     */
    private boolean isPathExcluded(String path, Set<String> excludedPaths) {
        if (excludedPaths == null || excludedPaths.isEmpty()) {
            return false;
        }
        return excludedPaths.stream().anyMatch(pattern -> pathMatcher.match(pattern, path));
    }

    /**
     * 判断安全要求列表中是否已包含指定方案组合，避免重复追加。
     */
    private boolean hasSecurityRequirement(List<SecurityRequirement> securityRequirements, Set<String> securitySchemeNames) {
        if (securityRequirements == null || securityRequirements.isEmpty()) {
            return false;
        }
        return securityRequirements.stream()
            .filter(Objects::nonNull)
            .anyMatch(requirement -> requirement.keySet().equals(securitySchemeNames));
    }
}
